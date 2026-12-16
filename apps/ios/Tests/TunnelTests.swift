import Network
import WebKit
import XCTest

@testable import Fire

/// A loopback TCP listener that echoes, or records the first line it hears.
final class LoopbackPeer: @unchecked Sendable {
    let listener: NWListener
    private let queue = DispatchQueue(label: "peer")
    private let lock = NSLock()
    private var _lines: [String] = []
    private var held: [NWConnection] = []
    var lines: [String] { lock.lock(); defer { lock.unlock() }; return _lines }

    init(echo: Bool) throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
        listener.newConnectionHandler = { [self] connection in
            held.append(connection)
            connection.start(queue: queue)
            func pump() {
                connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [self] data, _, done, _ in
                    guard let data, !data.isEmpty else { return }
                    lock.lock()
                    _lines.append(String(decoding: data, as: UTF8.self).components(separatedBy: "\r\n")[0])
                    lock.unlock()
                    if echo { connection.send(content: data, completion: .contentProcessed { _ in pump() }) }
                }
            }
            pump()
        }
    }

    func start() async -> UInt16 {
        await withCheckedContinuation { done in
            var resumed = false
            listener.stateUpdateHandler = { [self] state in
                if case .ready = state, !resumed { resumed = true; done.resume(returning: listener.port!.rawValue) }
            }
            listener.start(queue: queue)
        }
    }

    func stop() {
        listener.cancel()
        queue.async { [self] in held.forEach { $0.cancel() } }
    }
}

final class TunnelTests: XCTestCase {
    /// Send bytes to the tunnel and collect what comes back within a moment.
    func exchange(port: NWEndpoint.Port, _ text: String, wait: TimeInterval = 1.5) async -> String {
        let connection = NWConnection(host: "127.0.0.1", port: port, using: .tcp)
        let box = Box()
        connection.start(queue: .global())
        connection.send(content: Data(text.utf8), completion: .contentProcessed { _ in })
        func read() {
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, done, error in
                if let data { box.append(data) }
                if !done && error == nil { read() }
            }
        }
        read()
        try? await Task.sleep(nanoseconds: UInt64(wait * 1e9))
        connection.cancel()
        return box.text
    }

    final class Box: @unchecked Sendable {
        private let lock = NSLock()
        private var data = Data()
        func append(_ more: Data) { lock.lock(); data.append(more); lock.unlock() }
        var text: String { lock.lock(); defer { lock.unlock() }; return String(decoding: data, as: UTF8.self) }
    }

    func testCarriesTheLabelOverTheChosenRouteAndFallsBack() async throws {
        let mac = try LoopbackPeer(echo: true)
        let macPort = await mac.start()
        defer { mac.stop() }
        // A dead route first (nothing listens on port 9 here), then the Mac.
        let book = RouteBook([.direct("127.0.0.1", 9), .direct("127.0.0.1", Int(macPort))])
        let events = Box()
        let tunnel = try Tunnel(authority: "192.0.2.1:8851", book: book) { event in
            if case .opened(let route, _) = event { events.append(Data("\(route)".utf8)) }
        }
        _ = try await tunnel.start()
        defer { tunnel.stop() }
        let port = try XCTUnwrap(tunnel.listenerPort)
        let reply = await exchange(port: port, "CONNECT 192.0.2.1:8851 HTTP/1.1\r\nHost: 192.0.2.1:8851\r\n\r\nhello")
        XCTAssertTrue(reply.hasPrefix("HTTP/1.1 200 Connection Established\r\n\r\n"), reply)
        XCTAssertTrue(reply.hasSuffix("hello"), "bytes after CONNECT reach the Mac and come back")
        XCTAssertTrue(events.text.contains("\(macPort)"))
    }

    func testRefusesAnyOtherAuthority() async throws {
        let mac = try LoopbackPeer(echo: true)
        let macPort = await mac.start()
        defer { mac.stop() }
        let tunnel = try Tunnel(authority: "192.0.2.1:8851", book: RouteBook([.direct("127.0.0.1", Int(macPort))]))
        _ = try await tunnel.start()
        defer { tunnel.stop() }
        let port = try XCTUnwrap(tunnel.listenerPort)
        for other in ["CONNECT 192.0.2.1:443 HTTP/1.1", "CONNECT example.com:8851 HTTP/1.1", "GET / HTTP/1.1"] {
            let reply = await exchange(port: port, other + "\r\n\r\nhello", wait: 0.5)
            XCTAssertEqual(reply, "", other)
        }
        XCTAssertTrue(mac.lines.isEmpty, "nothing reached the Mac")
    }

    func testNoRouteAsksForALook() async throws {
        let looked = Box()
        let tunnel = try Tunnel(authority: "192.0.2.1:8851", book: RouteBook([.direct("127.0.0.1", 9)])) { event in
            if case .noRoute = event { looked.append(Data("look".utf8)) }
        }
        _ = try await tunnel.start()
        defer { tunnel.stop() }
        let reply = await exchange(port: try XCTUnwrap(tunnel.listenerPort), "CONNECT 192.0.2.1:8851 HTTP/1.1\r\n\r\n")
        XCTAssertEqual(reply, "", "never acknowledged")
        XCTAssertEqual(looked.text, "look")
    }

    func testAPathChangeClosesTunnelsOnTheLostInterfaceAtOnce() async throws {
        let mac = try LoopbackPeer(echo: true)
        let macPort = await mac.start()
        defer { mac.stop() }
        let tunnel = try Tunnel(authority: "192.0.2.1:8851", book: RouteBook([.direct("127.0.0.1", Int(macPort))]))
        _ = try await tunnel.start()
        defer { tunnel.stop() }
        let port = try XCTUnwrap(tunnel.listenerPort)
        let client = NWConnection(host: "127.0.0.1", port: port, using: .tcp)
        client.start(queue: .global())
        client.send(content: Data("CONNECT 192.0.2.1:8851 HTTP/1.1\r\n\r\n".utf8), completion: .contentProcessed { _ in })
        try await Task.sleep(nanoseconds: 500_000_000)
        var open = await tunnel.openRoutes()
        XCTAssertEqual(open.count, 1)
        tunnel.close(notOn: ["en0"])
        open = await tunnel.openRoutes()
        XCTAssertEqual(open.count, 1, "a loopback route isn't on any Wi-Fi interface: kept")
        tunnel.close(notOn: nil)
        try await Task.sleep(nanoseconds: 100_000_000)
        open = await tunnel.openRoutes()
        XCTAssertEqual(open.count, 0, "no network: every tunnel closes at once")
        client.cancel()
    }
}

/// Does WebKit send a store's page through the proxy set on it? Proved for the default store, which pairings made
/// without a relay have always used, and for a per-key store.
@MainActor
final class StoreProxyTests: XCTestCase {
    private func connects(through store: WKWebsiteDataStore) async throws -> [String] {
        let proxy = try LoopbackPeer(echo: false)
        let port = await proxy.start()
        defer { proxy.stop() }
        let before = store.proxyConfigurations
        defer { store.proxyConfigurations = before }
        var config = ProxyConfiguration(httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!))
        config.allowFailover = false
        store.proxyConfigurations = [config]
        let web = WKWebViewConfiguration()
        web.websiteDataStore = store
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 100, height: 100), configuration: web)
        // TEST-NET-1: never reachable directly, so only a proxied load is seen.
        view.load(URLRequest(url: URL(string: "https://192.0.2.1:8851/")!))
        for _ in 0..<50 where proxy.lines.isEmpty { try await Task.sleep(nanoseconds: 100_000_000) }
        view.stopLoading()
        return proxy.lines
    }

    func testTheDefaultStoreTakesAProxy() async throws {
        let lines = try await connects(through: .default())
        XCTAssertEqual(lines.first, "CONNECT 192.0.2.1:8851 HTTP/1.1")
    }

    func testAPerKeyStoreTakesAProxy() async throws {
        let lines = try await connects(through: WKWebsiteDataStore(forIdentifier: UUID()))
        XCTAssertEqual(lines.first, "CONNECT 192.0.2.1:8851 HTTP/1.1")
    }
}

final class TunnelIPv6Tests: XCTestCase {
    func testAnIPv6LabelIsTakenInBothForms() async throws {
        let mac = try LoopbackPeer(echo: true)
        let macPort = await mac.start()
        defer { mac.stop() }
        let tunnel = try Tunnel(authority: "[fd00::9]:8851", book: RouteBook([.direct("127.0.0.1", Int(macPort))]))
        _ = try await tunnel.start()
        defer { tunnel.stop() }
        let port = try XCTUnwrap(tunnel.listenerPort)
        for form in ["[fd00::9]:8851", "fd00::9:8851"] {
            let connection = NWConnection(host: "127.0.0.1", port: port, using: .tcp)
            let got = TunnelTests.Box()
            connection.start(queue: .global())
            connection.send(content: Data("CONNECT \(form) HTTP/1.1\r\n\r\n".utf8), completion: .contentProcessed { _ in })
            connection.receive(minimumIncompleteLength: 1, maximumLength: 1024) { data, _, _, _ in if let data { got.append(data) } }
            try await Task.sleep(nanoseconds: 500_000_000)
            connection.cancel()
            XCTAssertTrue(got.text.hasPrefix("HTTP/1.1 200"), form)
        }
    }
}

extension TunnelTests {
    func testAFallbackStillAsksForALook() async throws {
        let mac = try LoopbackPeer(echo: true)
        let macPort = await mac.start()
        defer { mac.stop() }
        let events = Box()
        let tunnel = try Tunnel(authority: "192.0.2.1:8851",
                                book: RouteBook([.direct("127.0.0.1", 9), .direct("127.0.0.1", Int(macPort))])) { event in
            if case .failed(let route) = event { events.append(Data("failed \(route);".utf8)) }
        }
        _ = try await tunnel.start()
        defer { tunnel.stop() }
        let reply = await exchange(port: try XCTUnwrap(tunnel.listenerPort), "CONNECT 192.0.2.1:8851 HTTP/1.1\r\n\r\nhi")
        XCTAssertTrue(reply.hasSuffix("hi"), "the next route carried it")
        XCTAssertEqual(events.text, "failed direct 127.0.0.1:9;", "and the dead route was reported")
    }
}
