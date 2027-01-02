import Foundation
import Network

/// What one pinned look at one route found.
enum Probe: Equatable {
    /// The pinned key matched and the Mac accepted the token.
    case verified(ProbeAnswer)
    /// The TLS key wasn't the pinned one; the bearer was never sent.
    case wrongKey
    case unreachable
    /// 401 with code "revoked".
    case revoked
    /// A bare 401 (an older Mac's answer to a label it doesn't hold, too).
    case unauthorized
    /// 421: this listener won't serve the label.
    case misdirected
    case refused
    /// iOS keeps the Wi-Fi's addresses from Fire: the local network is off for it in Settings.
    case networkOff
}

struct ProbeAnswer: Equatable {
    var cookies: [HTTPCookie] = []
    var answer: SessionAnswer?
    /// The address the route reached, when it's a direct one.
    var address: String?
}

protocol Prober: AnyObject {
    func probe(_ route: Route, pairing: Pairing) async -> Probe
}

protocol RelayStatusReader: AnyObject {
    /// The relay's HTTP status for a credential-free GET, or nil when it didn't answer.
    func status(of relay: URL) async -> Int?
}

/// The phone's network, as Reach needs it.
struct NetPath: Equatable {
    var satisfied: Bool
    /// Wi-Fi or Ethernet is up: direct routes may be dialled.
    var local: Bool
    /// The interfaces the path offers, by name.
    var interfaces: Set<String>

    static let wifi = NetPath(satisfied: true, local: true, interfaces: ["en0"])
    static let cellular = NetPath(satisfied: true, local: false, interfaces: ["pdp_ip0"])
    static let none = NetPath(satisfied: false, local: false, interfaces: [])

    init(satisfied: Bool, local: Bool, interfaces: Set<String>) {
        self.satisfied = satisfied
        self.local = local
        self.interfaces = interfaces
    }

    init(_ path: NWPath) {
        satisfied = path.status == .satisfied
        local = path.availableInterfaces.contains { $0.type == .wifi || $0.type == .wiredEthernet }
        interfaces = Set(path.availableInterfaces.map(\.name))
    }

    /// Says the phone's network now and each time it changes, until cancelled.
    static func watch(_ changed: @escaping @MainActor (NetPath) -> Void) -> NWPathMonitor {
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { update in
            var next = NetPath(update)
            #if targetEnvironment(simulator)
                // Proof runs can't take the Mac's own network down: `-offline` stands in for a phone with none.
                if ProcessInfo.processInfo.arguments.contains("-offline") { next = .none }
            #endif
            Task { @MainActor in changed(next) }
        }
        monitor.start(queue: .main)
        return monitor
    }
}

enum ReachState: Equatable {
    /// Opening, no route yet.
    case searching
    case connected(Route)
    /// The phone has no network.
    case offline
    /// The relay says the Mac's tunnel is down (530).
    case asleep
    /// The relay reaches the Mac but Fire doesn't answer (502).
    case fireClosed
    /// No relay or relay down, and the Mac isn't on this Wi-Fi.
    case cantReach
    /// The phone's local network is off for Fire, and nothing else reaches the Mac.
    case networkOff
    /// The relay shows the Mac with a different key.
    case newKey
    /// The Mac says this phone isn't paired.
    case revoked

    var connected: Bool { if case .connected = self { return true } else { return false } }

    /// The one line over the page; nil when nothing is wrong. A lost network (no network, or no route to the Mac from
    /// here) says only that, and offers nothing: the rounds keep looking and the page comes back by itself, over the relay when
    /// away. The Mac asleep or Fire closed says which; only the local network off, a new key or a revoked pairing
    /// asks for anything.
    func line(_ mac: String) -> String? {
        switch self {
        case .connected: return nil
        case .searching: return "Reaching \(mac)…"
        case .offline: return "No network."
        case .cantReach: return "Can't reach your computer. Same Wi-Fi?"
        case .networkOff: return "Local network is off."
        case .asleep: return "\(mac) is asleep or offline."
        case .fireClosed: return "Fire is closed on \(mac)."
        case .newKey: return "\(mac) has a new key. Pair again."
        case .revoked: return "Unpaired"
        }
    }

    /// The pairing is over from the Mac's side: its key changed, or it revoked this phone. Only then is Forget (or
    /// Pair again) offered; a network loss never offers it.
    var endsPairing: Bool { self == .newKey || self == .revoked }
}

/// Owns route choice for one pairing. Candidates: Bonjour results for this key, the Mac's `lan` list, the last address
/// that verified, the label's own address, and the relay. A route counts only after a pinned TLS handshake to the
/// Mac's key and a 200 from /phone/session with the bearer. A round races them all; a Wi-Fi route wins if it verifies
/// within the grace of the relay, otherwise the relay does, and a Wi-Fi route that verifies later takes over.
@MainActor
final class Reach {
    struct Timing {
        var connected: TimeInterval = 30
        var retry: TimeInterval = 3
        var retryMax: TimeInterval = 10
        var grace: TimeInterval = 0.3
        /// Rounds asked for by events never start closer together than this.
        var gap: TimeInterval = 1
    }

    private(set) var pairing: Pairing
    let book = RouteBook()
    var timing: Timing
    private let prober: Prober
    private let relayStatus: RelayStatusReader

    private(set) var state: ReachState = .searching {
        didSet { if state != oldValue { onState?(state) } }
    }
    /// The verified routes, best first: what the tunnel dials.
    private(set) var verified: [Route] = []
    private(set) var path = NetPath.wifi
    private(set) var bonjour: [NWEndpoint] = []

    /// A route verified: its cookies and the Mac's answer.
    var onVerified: ((ProbeAnswer, Route) -> Void)?
    var onState: ((ReachState) -> Void)?
    /// The path changed: close connections not on these interfaces (nil: all of them).
    var onPathLost: ((Set<String>?) -> Void)?

    private var loop: Task<Void, Never>?
    private var wanted = false
    private var wake: CheckedContinuation<Void, Never>?
    private var timer: Task<Void, Never>?
    private var lastRound = Date.distantPast
    private(set) var rounds = 0

    init(pairing: Pairing, prober: Prober, relayStatus: RelayStatusReader, timing: Timing = Timing()) {
        self.pairing = pairing
        self.prober = prober
        self.relayStatus = relayStatus
        self.timing = timing
        book.set(verified: [], fallback: fallback(candidates()))
    }

    var label: Route { .direct(pairing.labelEndpoint) }

    /// Every route worth a look now, best first. Direct routes only while Wi-Fi or Ethernet is up.
    func candidates() -> [Route] {
        var list: [Route] = []
        func add(_ route: Route) { if !list.contains(route) { list.append(route) } }
        if path.local {
            for endpoint in bonjour { add(.direct(endpoint)) }
            let port = pairing.doorPort ?? pairing.port
            for address in pairing.lan ?? [] { add(.direct(address, port)) }
            if let last = pairing.last { add(.direct(last, port)) }
            add(label)
        }
        if let relay = pairing.relayRoute { add(.relay(relay)) }
        return list
    }

    /// With nothing verified, the page may still try the label's own address and the relay (what earlier builds
    /// dialled). Unverified Wi-Fi candidates never carry the page: an older Mac answers a label it doesn't hold with
    /// a 401 the page could read as unpaired.
    private func fallback(_ routes: [Route]) -> [Route] { routes.filter { $0 == label || $0.isRelay } }

    // MARK: Events

    /// The pairing learned a route or a name. The label, key and token are the same.
    func update(_ next: Pairing) {
        guard next.identity == pairing.identity else { return }
        let routes = pairing.relayRoute != next.relayRoute || pairing.lan != next.lan || pairing.doorPort != next.doorPort
        pairing = next
        if routes { look() }
    }

    func pathChanged(_ next: NetPath) {
        let before = path
        path = next
        onPathLost?(next.satisfied ? next.interfaces : nil)
        if !next.satisfied {
            verified = []
            book.set(verified: [], fallback: [])
            if state != .revoked { state = .offline }
        } else if !next.local {
            verified.removeAll { !$0.isRelay }
            book.set(verified: verified, fallback: fallback(candidates()))
        }
        if next != before { look() }
    }

    func bonjourChanged(_ endpoints: [NWEndpoint]) {
        guard endpoints != bonjour else { return }
        bonjour = endpoints
        look()
    }

    /// Look now, not at the next tick: launch, foreground, a path or Bonjour change, a tunnel that couldn't open.
    func look() {
        wanted = true
        wakeUp()
    }

    /// A connection couldn't open on a route. While connected that's news: look now. While not, the page's own
    /// retries don't speed the rounds past their 3 s easing to 10 s.
    func tunnelFailed() {
        if state.connected { look() }
    }

    func start() {
        guard loop == nil else { return }
        loop = Task { [weak self] in
            var retry = self?.timing.retry ?? 3
            while !Task.isCancelled {
                guard let self else { return }
                await self.round()
                if Task.isCancelled || self.state == .revoked { return }
                let pause: TimeInterval
                if self.state.connected {
                    pause = self.timing.connected
                    retry = self.timing.retry
                } else {
                    pause = retry
                    retry = min(retry * 1.5, self.timing.retryMax)
                }
                await self.rest(pause)
            }
        }
    }

    func stop() {
        loop?.cancel()
        loop = nil
        wakeUp()
        // Nothing is known until the next start's first round, which then says what it finds, the same route too.
        state = .searching
    }

    private func rest(_ seconds: TimeInterval) async {
        if !wanted {
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                wake = done
                timer = Task { [weak self] in
                    // A timer cancelled by an earlier wake must not cut the next rest short.
                    guard (try? await Task.sleep(nanoseconds: UInt64(seconds * 1e9))) != nil else { return }
                    self?.wakeUp()
                }
            }
        }
        wanted = false
        let since = Date().timeIntervalSince(lastRound)
        if since < timing.gap { try? await Task.sleep(nanoseconds: UInt64((timing.gap - since) * 1e9)) }
    }

    private func wakeUp() {
        timer?.cancel()
        timer = nil
        if let wake {
            self.wake = nil
            wake.resume()
        }
    }

    // MARK: A round

    private enum Outcome {
        case probe(Route, Probe)
        case grace
    }

    /// What a round has seen so far.
    private struct Tally {
        enum Step { case publish, hold, stop, wait }

        var found: [Route] = []
        var relayOK = false
        var relayHeld = false
        var relayFailure: Probe?
        var revoked = false
        var newKey = false
        var networkOff = false
        var directsLeft: Int

        mutating func record(_ route: Route, _ result: Probe, label: Route) -> Step {
            if !route.isRelay { directsLeft -= 1 }
            switch result {
            case .verified where route.isRelay:
                relayOK = true
                // A Wi-Fi route still out gets the grace before the relay is used.
                guard found.isEmpty && directsLeft > 0 else { return .publish }
                relayHeld = true
                return .hold
            case .verified:
                found.append(route)
                relayHeld = false
                return .publish
            case .revoked:
                revoked = true
                return .stop
            case .unauthorized where route == label:
                // At the label's own address a bare 401 is the token. Elsewhere, the relay included, it may be an
                // older Mac (before v0.1.79 over the relay, before v0.1.81 on its Wi-Fi) refusing a label it doesn't
                // hold: never final there.
                revoked = true
                return .stop
            case .wrongKey where route.isRelay:
                newKey = true
            case .networkOff where !route.isRelay:
                networkOff = true
            default:
                // A direct candidate that fails the pin is another device at that address: dropped quietly.
                if route.isRelay { relayFailure = result }
            }
            if !route.isRelay, directsLeft == 0, relayHeld {
                relayHeld = false
                return .publish
            }
            return .wait
        }
    }

    /// Race every candidate once and settle the routes and the state.
    func round() async {
        lastRound = Date()
        rounds += 1
        guard path.satisfied else {
            verified = []
            book.set(verified: [], fallback: [])
            state = .offline
            return
        }
        let routes = candidates()
        book.set(verified: verified, fallback: fallback(routes))
        guard !routes.isEmpty else {
            verified = []
            state = .cantReach
            return
        }
        let relay = routes.first { $0.isRelay }
        let pairing = self.pairing
        let prober = self.prober
        let grace = timing.grace
        let label = self.label
        var tally = Tally(directsLeft: routes.filter { !$0.isRelay }.count)

        await withTaskGroup(of: Outcome.self) { group in
            for route in routes {
                group.addTask { .probe(route, await prober.probe(route, pairing: pairing)) }
            }
            while let outcome = await group.next() {
                guard case .probe(let route, let result) = outcome else {
                    if tally.relayHeld {
                        tally.relayHeld = false
                        publish(tally, relay: relay, routes: routes)
                    }
                    continue
                }
                if case .verified(let answer) = result { onVerified?(answer, route) }
                switch tally.record(route, result, label: label) {
                case .publish: publish(tally, relay: relay, routes: routes)
                case .hold:
                    group.addTask {
                        try? await Task.sleep(nanoseconds: UInt64(grace * 1e9))
                        return .grace
                    }
                case .stop: group.cancelAll()
                case .wait: break
                }
            }
        }
        await settle(tally, relay: relay, routes: routes)
    }

    private func publish(_ tally: Tally, relay: Route?, routes: [Route]) {
        // A round still out when the network went away doesn't speak for the network now.
        // Nor does one that was stopped.
        guard path.satisfied, !Task.isCancelled else { return }
        verified = tally.found + (tally.relayOK ? relay.map { [$0] } ?? [] : [])
        book.set(verified: verified, fallback: fallback(routes))
        if let first = verified.first { state = .connected(first) }
    }

    /// The end of a round: the routes that verified, or what the person is told.
    private func settle(_ tally: Tally, relay: Route?, routes: [Route]) async {
        guard !Task.isCancelled else { return }
        guard path.satisfied else {
            if !tally.revoked { return }
            verified = []
            state = .revoked
            return
        }
        if tally.revoked {
            verified = []
            book.set(verified: [], fallback: [])
            state = .revoked
            return
        }
        publish(tally, relay: relay, routes: routes)
        guard verified.isEmpty else { return }
        if tally.newKey {
            state = .newKey
        } else if case .relay(let url) = relay, tally.relayFailure == .unreachable {
            let status = await relayStatus.status(of: url)
            guard !Task.isCancelled else { return }
            switch status {
            case 530: state = .asleep
            case 502: state = .fireClosed
            default: state = tally.networkOff ? .networkOff : .cantReach
            }
        } else {
            state = tally.networkOff ? .networkOff : .cantReach
        }
    }
}

// MARK: The live pieces

/// A pinned look at one route: a loopback tunnel held to that route alone, and URLSession through it with the
/// pinned delegate, so the bearer goes out only once the Mac's key matched.
final class DoorProber: Prober {
    /// It tells the Mac this phone let go of the pairing, in place of asking for a session (Goodbye.swift).
    private let saysGoodbye: Bool
    init(saysGoodbye: Bool = false) { self.saysGoodbye = saysGoodbye }

    func probe(_ route: Route, pairing: Pairing) async -> Probe {
        #if targetEnvironment(simulator)
            let started = Date()
            let result = await look(route, pairing: pairing)
            NSLog("FirePhone reach: probe %@ -> %@ in %.2fs", "\(route)", "\(result)".prefix(40).description,
                  Date().timeIntervalSince(started))
            return result
        #else
            return await look(route, pairing: pairing)
        #endif
    }

    private func look(_ route: Route, pairing: Pairing) async -> Probe {
        let remote = Remote()
        guard let tunnel = try? Tunnel(authority: pairing.authority, book: RouteBook([route]), onEvent: { event in
            if case .opened(_, let endpoint) = event { remote.open(endpoint) }
        }) else { return .unreachable }
        tunnel.directTimeout = 3
        defer { tunnel.stop() }
        guard let proxy = try? await tunnel.start() else { return .unreachable }
        let door = Door(pairing, timeout: route.isRelay ? 10 : 4, proxy: proxy)
        defer { door.invalidate() }
        do {
            let session = saysGoodbye ? nil : try await door.session(pairing)
            if saysGoodbye { try await door.forget(pairing) }
            // The system dials loopback, link-local and some IPv6 labels itself, past any proxy: then the answer came
            // from the label's own address, not from this route.
            guard remote.opened || route == .direct(pairing.labelEndpoint) else { return .unreachable }
            var address: String?
            if case .direct(let endpoint) = route { address = remote.address ?? Remote.address(of: endpoint) }
            return .verified(ProbeAnswer(cookies: session?.cookies ?? [], answer: session?.answer, address: address))
        } catch let failure as Door.Failure {
            switch failure {
            case .wrongMac: return .wrongKey
            case .revoked: return .revoked
            case .unauthorized: return .unauthorized
            case .misdirected: return .misdirected
            case .unreachable: return !route.isRelay && (tunnel.networkOff || Trial.networkOff) ? .networkOff : .unreachable
            default: return .refused
            }
        } catch {
            return .unreachable
        }
    }

    private final class Remote: @unchecked Sendable {
        private let lock = NSLock()
        private var endpoint: NWEndpoint?
        private var used = false
        func open(_ endpoint: NWEndpoint?) {
            lock.lock()
            self.endpoint = endpoint
            used = true
            lock.unlock()
        }
        var opened: Bool {
            lock.lock()
            defer { lock.unlock() }
            return used
        }
        var address: String? {
            lock.lock()
            defer { lock.unlock() }
            return endpoint.flatMap(Self.address(of:))
        }

        /// A numeric address the phone can dial again, from an endpoint that names one.
        static func address(of endpoint: NWEndpoint) -> String? {
            guard case .hostPort(let host, _) = endpoint else { return nil }
            let text: String
            switch host {
            case .ipv4(let address): text = "\(address)"
            case .ipv6(let address): text = "\(address)"
            case .name(let name, _): text = name
            @unknown default: return nil
            }
            return SessionAnswer.address(text.components(separatedBy: "%")[0])
        }
    }
}

/// The relay's own status, read without credentials: Cloudflare answers 530 when the Mac's tunnel is down and 502
/// when the tunnel is up with nothing behind it.
final class RelayStatusCheck: RelayStatusReader {
    func status(of relay: URL) async -> Int? {
        guard var parts = URLComponents(url: relay, resolvingAgainstBaseURL: false) else { return nil }
        parts.scheme = "https"
        guard let url = parts.url else { return nil }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 6
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        guard let (_, response) = try? await session.data(from: url) else { return nil }
        return (response as? HTTPURLResponse)?.statusCode
    }
}

/// Bonjour `_firephone._tcp`: the Mac advertises a key prefix in its TXT (`v=1`, `fp=<16 characters>`). A result is
/// only an address; the key is checked by the probe like any other route.
final class BonjourWatch {
    static let type = "_firephone._tcp"
    private let prefix: String
    private let onChange: ([NWEndpoint]) -> Void
    private var browser: NWBrowser?

    init(fingerprint: String, onChange: @escaping ([NWEndpoint]) -> Void) {
        prefix = String(Pin.normalize(fingerprint).prefix(16))
        self.onChange = onChange
    }

    static func matches(_ metadata: NWBrowser.Result.Metadata, prefix: String) -> Bool {
        guard case .bonjour(let txt) = metadata else { return false }
        return txt["v"] == "1" && txt["fp"] == prefix
    }

    func start() {
        let parameters = NWParameters()
        parameters.includePeerToPeer = false
        parameters.prohibitedInterfaceTypes = [.cellular]
        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: Self.type, domain: nil), using: parameters)
        browser.browseResultsChangedHandler = { [weak self] results, _ in
            guard let self else { return }
            let found = results.filter { Self.matches($0.metadata, prefix: self.prefix) }.map(\.endpoint)
            self.onChange(found.sorted { "\($0)" < "\($1)" })
        }
        browser.stateUpdateHandler = { [weak self] state in
            if case .failed = state {
                self?.onChange([])
                DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in self?.restart() }
            }
        }
        browser.start(queue: .main)
        self.browser = browser
    }

    private func restart() {
        guard browser != nil else { return }
        browser?.cancel()
        start()
    }

    func stop() {
        browser?.cancel()
        browser = nil
    }
}
