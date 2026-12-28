import Foundation
import Network

/// One way to the Mac. A direct route dials the door on the Wi-Fi or Ethernet, never cellular; the relay route opens
/// a WebSocket to the relay and carries the same bytes in binary frames. Either way the inner TLS runs end to end to
/// the Mac's door, pinned to its key.
enum Route: Hashable, CustomStringConvertible {
    case direct(NWEndpoint)
    case relay(URL)

    var isRelay: Bool { if case .relay = self { return true } else { return false } }

    var description: String {
        switch self {
        case .direct(let endpoint): return "direct \(endpoint)"
        case .relay(let url): return "relay \(url.host ?? "?")"
        }
    }

    static func direct(_ host: String, _ port: Int) -> Route {
        .direct(.hostPort(host: NWEndpoint.Host(host), port: NWEndpoint.Port(rawValue: UInt16(port)) ?? 443))
    }
}

/// The routes a tunnel may use for a new connection, best first. Written by Reach, read on the tunnel's queue.
final class RouteBook: @unchecked Sendable {
    private let lock = NSLock()
    private var verified: [Route]
    private var fallback: [Route]

    init(_ routes: [Route] = [], fallback: [Route] = []) {
        verified = routes
        self.fallback = fallback
    }

    func set(verified: [Route], fallback: [Route]) {
        lock.lock()
        self.verified = verified
        self.fallback = fallback
        lock.unlock()
    }

    /// The verified routes first; with none verified yet, every candidate (the page's TLS still pins the key).
    var routes: [Route] {
        lock.lock()
        defer { lock.unlock() }
        return verified.isEmpty ? fallback : verified
    }
}

/// What a tunnel tells its owner.
enum TunnelEvent {
    /// A connection could not open on any route: look again now.
    case noRoute
    /// A connection could not open on this route (it may have opened on the next one): look again now.
    case failed(Route)
    /// A connection opened on this route, to this remote address.
    case opened(Route, NWEndpoint?)
}

/// The app's private CONNECT proxy for one pairing's page. It listens on loopback only and accepts CONNECT only for
/// the paired label. Each connection dials the best route before acknowledging CONNECT, falling back to the next
/// route, so a switch never replays an HTTP request.
final class Tunnel: @unchecked Sendable {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "Fire.tunnel")
    private let authority: String
    private let book: RouteBook
    private let onEvent: @Sendable (TunnelEvent) -> Void
    private let streams = StreamRegistry()
    private var starting = true
    /// iOS kept the last address on the Wi-Fi from Fire: the local network is off for it in Settings.
    var networkOff: Bool { queue.sync { streams.networkOff } }
    /// How long a direct route has to open before the next route is tried.
    var directTimeout: TimeInterval = 2

    init(authority: String, book: RouteBook, onEvent: @escaping @Sendable (TunnelEvent) -> Void = { _ in }) throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
        self.authority = authority
        self.book = book
        self.onEvent = onEvent
    }

    func start() async throws -> ProxyConfiguration {
        try await withCheckedThrowingContinuation { continuation in
            listener.newConnectionHandler = { [weak self] client in
                guard let self else { client.cancel(); return }
                let key = ObjectIdentifier(client)
                let stream = TunnelStream(client, authority, book, directTimeout, queue, onEvent, onNetwork: { [weak streams] in streams?.networkOff = $0 }) { [weak streams] in
                    streams?.active.removeValue(forKey: key)
                }
                streams.active[key] = stream
                stream.start()
            }
            listener.stateUpdateHandler = { [weak self] state in
                guard let self, starting else { return }
                switch state {
                case .ready:
                    guard let port = listener.port else { return }
                    starting = false
                    var proxy = ProxyConfiguration(httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: port))
                    proxy.allowFailover = false
                    continuation.resume(returning: proxy)
                case .failed(let error):
                    starting = false
                    continuation.resume(throwing: error)
                default: break
                }
            }
            listener.start(queue: queue)
        }
    }

    /// The loopback port it listens on.
    var listenerPort: NWEndpoint.Port? { listener.port }

    /// The phone's path changed: close every connection on an interface that's gone, at once, so the page's own
    /// recovery starts instead of waiting on a TCP timeout. `interfaces` nil means no network at all.
    func close(notOn interfaces: Set<String>?) {
        queue.async { [streams] in
            for stream in Array(streams.active.values) where stream.lost(interfaces) { stream.close() }
        }
    }

    /// Connections open now, by route (proof runs and tests).
    func openRoutes() async -> [Route] {
        await withCheckedContinuation { done in
            queue.async { [streams] in done.resume(returning: streams.active.values.compactMap(\.route)) }
        }
    }

    func stop() {
        listener.cancel()
        queue.async { [streams] in
            for stream in Array(streams.active.values) { stream.close() }
        }
    }

    deinit { stop() }
}

/// Accessed on the tunnel's serial queue.
private final class StreamRegistry {
    var active: [ObjectIdentifier: TunnelStream] = [:]
    var networkOff = false
}

private final class TunnelStream {
    private let client: NWConnection
    private let authority: String
    private let book: RouteBook
    private let directTimeout: TimeInterval
    private let queue: DispatchQueue
    private let onEvent: (TunnelEvent) -> Void
    private let onNetwork: (Bool) -> Void
    private let onClose: () -> Void
    private var pending: [Route] = []
    private var authorities: [String] {
        guard authority.hasPrefix("[") else { return [authority] }
        return [authority, authority.replacingOccurrences(of: "[", with: "").replacingOccurrences(of: "]", with: "")]
    }
    private var upstream: NWConnection?
    private(set) var route: Route?
    private var interface: NWInterface?
    private var established = false
    private var header = Data()
    private var closed = false

    init(_ client: NWConnection, _ authority: String, _ book: RouteBook, _ directTimeout: TimeInterval,
         _ queue: DispatchQueue, _ onEvent: @escaping (TunnelEvent) -> Void,
         onNetwork: @escaping (Bool) -> Void, onClose: @escaping () -> Void) {
        self.client = client
        self.authority = authority
        self.book = book
        self.directTimeout = directTimeout
        self.queue = queue
        self.onEvent = onEvent
        self.onNetwork = onNetwork
        self.onClose = onClose
    }

    func start() {
        client.stateUpdateHandler = { [self] state in
            switch state {
            case .ready: readHeader()
            case .failed, .cancelled: close()
            default: break
            }
        }
        client.start(queue: queue)
        queue.asyncAfter(deadline: .now() + 20) { [weak self] in
            if let self, !established { close() }
        }
    }

    /// Whether this connection rode an interface that is no longer there.
    func lost(_ interfaces: Set<String>?) -> Bool {
        guard let interfaces else { return true }
        guard let interface, interface.type != .loopback else { return false }
        return !interfaces.contains(interface.name)
    }

    private func readHeader() {
        client.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [self] bytes, _, end, error in
            guard !closed, let bytes, !end, error == nil else { close(); return }
            header.append(bytes)
            guard header.count <= 8192 else { close(); return }
            guard let separator = header.range(of: Data("\r\n\r\n".utf8)) else { readHeader(); return }
            let line = String(decoding: header[..<separator.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")[0]
            // WebKit names an IPv6 label without brackets ("CONNECT fd00::9:8851"); both forms are the one label.
            let named = authorities.contains { line == "CONNECT \($0) HTTP/1.1" || line == "CONNECT \($0) HTTP/1.0" }
            guard named else {
                close(); return
            }
            header.removeSubrange(..<separator.upperBound)
            pending = book.routes
            next()
        }
    }

    /// Dial the next route; with none left, give up and ask for a look.
    private func next() {
        guard !closed else { return }
        guard !pending.isEmpty else {
            onEvent(.noRoute)
            close()
            return
        }
        let attempt = pending.removeFirst()
        let connection: NWConnection
        switch attempt {
        case .direct(var endpoint):
            #if targetEnvironment(simulator)
                // Proof runs: `-map <label>=<address>` stands a scratch door on loopback in for a Wi-Fi address.
                if case .hostPort(let host, let port) = endpoint, let to = Self.map["\(host)"] {
                    endpoint = .hostPort(host: NWEndpoint.Host(to), port: port)
                }
            #endif
            let parameters = NWParameters.tcp
            parameters.prohibitedInterfaceTypes = [.cellular]
            connection = NWConnection(to: endpoint, using: parameters)
        case .relay(let url):
            let parameters = NWParameters.tls
            let options = NWProtocolWebSocket.Options()
            options.autoReplyPing = true
            options.maximumMessageSize = 65536
            parameters.defaultProtocolStack.applicationProtocols.insert(options, at: 0)
            connection = NWConnection(to: .url(url), using: parameters)
        }
        upstream = connection
        route = attempt
        connection.stateUpdateHandler = { [self, weak connection] state in
            guard let connection, upstream === connection, !closed else { return }
            switch state {
            case .ready:
                established = true
                interface = connection.currentPath?.availableInterfaces.first
                onEvent(.opened(attempt, connection.currentPath?.remoteEndpoint))
                client.send(content: Data("HTTP/1.1 200 Connection Established\r\n\r\n".utf8),
                            completion: .contentProcessed { [self] error in
                    guard error == nil else { close(); return }
                    readUpstream()
                    if header.isEmpty { readClient() } else { forward(header); header.removeAll() }
                })
            case .failed, .waiting:
                if established { close() } else { abandon(connection) }
            default: break
            }
        }
        connection.start(queue: queue)
        queue.asyncAfter(deadline: .now() + (attempt.isRelay ? 8 : directTimeout)) { [weak self, weak connection] in
            if let self, let connection, upstream === connection, !established { abandon(connection) }
        }
    }

    private func abandon(_ connection: NWConnection) {
        if route?.isRelay == false { onNetwork(connection.currentPath?.unsatisfiedReason == .localNetworkDenied) }
        if let route { onEvent(.failed(route)) }
        connection.stateUpdateHandler = nil
        connection.cancel()
        upstream = nil
        route = nil
        next()
    }

    private var usingWebSocket: Bool { route?.isRelay == true }

    #if targetEnvironment(simulator)
        static let map: [String: String] = {
            let args = ProcessInfo.processInfo.arguments
            var out: [String: String] = [:]
            for (index, arg) in args.enumerated() where arg == "-map" && index + 1 < args.count {
                let pair = args[index + 1].split(separator: "=", maxSplits: 1).map(String.init)
                if pair.count == 2 { out[pair[0]] = pair[1] }
            }
            return out
        }()
    #endif

    private func forward(_ bytes: Data) {
        var context = NWConnection.ContentContext.defaultMessage
        if usingWebSocket {
            let frame = NWProtocolWebSocket.Metadata(opcode: .binary)
            context = NWConnection.ContentContext(identifier: "TLS", metadata: [frame])
        }
        upstream?.send(content: bytes, contentContext: context, isComplete: true,
                       completion: .contentProcessed { [self] error in
            if error == nil { readClient() } else { close() }
        })
    }

    private func readClient() {
        client.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [self] bytes, _, _, error in
            if let bytes, !bytes.isEmpty, error == nil { forward(bytes) } else { close() }
        }
    }

    private func readUpstream() {
        let received: (Data?, NWConnection.ContentContext?, Bool, NWError?) -> Void = { [self] bytes, context, _, error in
            if usingWebSocket {
                let opcode = (context?.protocolMetadata(definition: NWProtocolWebSocket.definition)
                              as? NWProtocolWebSocket.Metadata)?.opcode
                if opcode == .ping || opcode == .pong { readUpstream(); return }
                guard opcode == .binary else { close(); return }
            }
            guard let bytes, !bytes.isEmpty, error == nil else { close(); return }
            client.send(content: bytes, completion: .contentProcessed { [self] error in
                if error == nil { readUpstream() } else { close() }
            })
        }
        if usingWebSocket { upstream?.receiveMessage(completion: received) }
        else { upstream?.receive(minimumIncompleteLength: 1, maximumLength: 65536, completion: received) }
    }

    func close() {
        guard !closed else { return }
        closed = true
        client.stateUpdateHandler = nil
        upstream?.stateUpdateHandler = nil
        upstream?.cancel()
        client.cancel()
        onClose()
    }
}
