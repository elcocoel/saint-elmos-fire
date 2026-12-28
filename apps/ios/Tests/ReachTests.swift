import Network
import XCTest

@testable import Fire

/// Answers each route from a table, after a delay; records what was asked.
final class FakeProber: Prober, @unchecked Sendable {
    private let lock = NSLock()
    private var table: [Route: (Probe, TimeInterval)]
    private(set) var asked: [Route] = []

    init(_ table: [Route: (Probe, TimeInterval)] = [:]) { self.table = table }

    func set(_ route: Route, _ result: Probe, after delay: TimeInterval = 0.01) {
        lock.lock()
        table[route] = (result, delay)
        lock.unlock()
    }

    func probe(_ route: Route, pairing: Pairing) async -> Probe {
        lock.lock()
        asked.append(route)
        let (result, delay) = table[route] ?? (.unreachable, 0.01)
        lock.unlock()
        try? await Task.sleep(nanoseconds: UInt64(delay * 1e9))
        return result
    }
}

/// The relay's own answer to a credential-free GET.
final class FakeRelay: RelayStatusReader {
    var code: Int?
    private(set) var asked = 0
    init(_ code: Int? = nil) { self.code = code }
    func status(of relay: URL) async -> Int? {
        asked += 1
        return code
    }
}

@MainActor
final class ReachTests: XCTestCase {
    static let relayURL = URL(string: "wss://relay.example/v1")!
    static let fp = "qlflWTz5RHRoPk9Ao9F4UNBNqo-4PvQxI-vLPKG1amk"

    /// The iPad: paired with a relay in the QR.
    static let relayed = Pairing(host: "192.168.1.98", port: 8851, fingerprint: fp, token: "tok", deviceID: "dev",
                                 name: "Studio", relay: relayURL)
    /// The iPhone: paired before relays existed, at an address the Mac no longer holds.
    static let legacy = Pairing(host: "192.168.1.98", port: 8851, fingerprint: fp, token: "tok", deviceID: "dev",
                                name: "Studio")

    let label = Route.direct("192.168.1.98", 8851)
    let relay = Route.relay(relayURL)
    let moved = Route.direct("192.168.1.99", 8851)
    let bonjourMac = NWEndpoint.service(name: "f1a2b3c4", type: "_firephone._tcp", domain: "local.", interface: nil)
    let bonjourOther = NWEndpoint.service(name: "0badc0de", type: "_firephone._tcp", domain: "local.", interface: nil)
    var viaBonjour: Route { .direct(bonjourMac) }
    let ok = Probe.verified(ProbeAnswer())

    private func reach(_ prober: FakeProber, _ relayStatus: FakeRelay = FakeRelay(), pairing: Pairing = relayed,
                       path: NetPath = .wifi, bonjour: [NWEndpoint] = []) -> Reach {
        var timing = Reach.Timing()
        timing.gap = 0
        let reach = Reach(pairing: pairing, prober: prober, relayStatus: relayStatus, timing: timing)
        reach.pathChanged(path)
        reach.bonjourChanged(bonjour)
        return reach
    }

    // MARK: Walking out of the house

    /// Home Wi-Fi, a moment with no network, cellular, home again: a network loss says only that and never
    /// offers Forget; with a relay the phone is back over it while away, without one it waits for home.
    func testLeavingHomeOffersNothing() async {
        for pairing in [Self.relayed, Self.legacy] {
            let prober = FakeProber()
            prober.set(label, ok)
            prober.set(relay, ok)
            let reach = reach(prober, pairing: pairing)
            await reach.round()
            XCTAssertEqual(reach.state, .connected(label))
            // The Wi-Fi drops before cellular takes over.
            reach.pathChanged(.none)
            XCTAssertEqual(reach.state, .offline)
            XCTAssertEqual(reach.state.line("Studio"), "No network.")
            XCTAssertFalse(reach.state.endsPairing, "no network never offers Forget")
            // Out of the house, on cellular: the label isn't dialled off Wi-Fi.
            prober.set(label, .unreachable)
            reach.pathChanged(.cellular)
            await reach.round()
            if pairing.relayRoute != nil {
                XCTAssertEqual(reach.state, .connected(relay), "away over the relay")
            } else {
                XCTAssertEqual(reach.state, .cantReach)
                XCTAssertEqual(reach.state.line("Studio"), "Can't reach your computer. Same Wi-Fi?")
                XCTAssertFalse(reach.state.endsPairing, "no relay, away: still never Forget")
            }
            // Back in range.
            prober.set(label, ok)
            reach.pathChanged(.wifi)
            await reach.round()
            XCTAssertEqual(reach.state, .connected(label), "home again by itself")
        }
    }

    // MARK: The matrix, layer A

    struct Row {
        let name: String
        var pairing: Pairing = ReachTests.relayed
        var path: NetPath = .wifi
        var bonjour = false
        var results: [Route: Probe] = [:]
        var relayCode: Int? = nil
        let state: ReachState
        var line: String? = nil
    }

    func testMatrix() async {
        let rows: [Row] = [
            Row(name: "At home, open the app: the Wi-Fi, no line", bonjour: true,
                results: [viaBonjour: ok, label: .unreachable, relay: ok], state: .connected(viaBonjour)),
            Row(name: "Wi-Fi to cellular: the relay, no line", path: .cellular,
                results: [label: ok, relay: ok], state: .connected(relay)),
            Row(name: "The Mac's address moved: Bonjour finds it, the label stays", bonjour: true,
                results: [viaBonjour: ok, label: .unreachable, relay: .unreachable], state: .connected(viaBonjour)),
            Row(name: "The iPhone: no relay, stale label, Bonjour finds the Mac", pairing: Self.legacy, bonjour: true,
                results: [viaBonjour: ok, label: .unreachable], state: .connected(viaBonjour)),
            Row(name: "Relay down, at home: Wi-Fi only, no line",
                results: [label: ok, relay: .unreachable], state: .connected(label)),
            Row(name: "Relay down, away", path: .cellular, results: [relay: .unreachable],
                state: .cantReach, line: "Can't reach your computer. Same Wi-Fi?"),
            Row(name: "Mac asleep (relay 530)", path: .cellular, results: [relay: .unreachable], relayCode: 530,
                state: .asleep, line: "Studio is asleep or offline."),
            Row(name: "Fire closed on the Mac (relay 502)", path: .cellular, results: [relay: .unreachable],
                relayCode: 502, state: .fireClosed, line: "Fire is closed on Studio."),
            Row(name: "Mac asleep, seen from home Wi-Fi too", results: [label: .unreachable, relay: .unreachable],
                relayCode: 530, state: .asleep, line: "Studio is asleep or offline."),
            Row(name: "A different Wi-Fi: another device at the old address, quietly the relay",
                results: [label: .wrongKey, relay: ok], state: .connected(relay)),
            Row(name: "Guest Wi-Fi that isolates devices: relay",
                results: [label: .unreachable, relay: ok], state: .connected(relay)),
            Row(name: "VPN on the phone: whatever it allows, here the relay",
                path: NetPath(satisfied: true, local: false, interfaces: ["utun3", "pdp_ip0"]),
                results: [relay: ok], state: .connected(relay)),
            Row(name: "Device revoked on the Mac", results: [label: .revoked, relay: ok],
                state: .revoked, line: "Unpaired"),
            Row(name: "The Mac's key replaced: the relay shows a different key", path: .cellular,
                results: [relay: .wrongKey], state: .newKey, line: "Studio has a new key. Pair again."),
            Row(name: "The Mac's key replaced, at home: the old address fails the pin, the relay says new key",
                results: [label: .wrongKey, relay: .wrongKey], state: .newKey, line: "Studio has a new key. Pair again."),
            Row(name: "Local Network denied: relay only, no line",
                results: [label: .unreachable, relay: ok], state: .connected(relay)),
            Row(name: "No relay, and the Mac isn't on this Wi-Fi", pairing: Self.legacy, results: [label: .unreachable],
                state: .cantReach, line: "Can't reach your computer. Same Wi-Fi?"),
            Row(name: "No relay, Local Network denied: Settings", pairing: Self.legacy, results: [label: .networkOff],
                state: .networkOff, line: "Local network is off."),
            Row(name: "Local Network denied, the relay down too: Settings", results: [label: .networkOff, relay: .unreachable],
                state: .networkOff, line: "Local network is off."),
            Row(name: "Local Network denied, relay up: no line", results: [label: .networkOff, relay: ok], state: .connected(relay)),
            Row(name: "Local Network denied, the Mac asleep: the relay's word", results: [label: .networkOff, relay: .unreachable],
                relayCode: 530, state: .asleep, line: "Studio is asleep or offline."),
            Row(name: "No relay, on cellular", pairing: Self.legacy, path: .cellular,
                state: .cantReach, line: "Can't reach your computer. Same Wi-Fi?"),
            Row(name: "The phone has no network", path: .none, results: [label: ok, relay: ok],
                state: .offline, line: "No network."),
            Row(name: "Old Mac: a bare 401 at a Bonjour address is not revoked", bonjour: true,
                results: [viaBonjour: .unauthorized, label: .unreachable, relay: ok], state: .connected(relay)),
            Row(name: "Old Mac: a bare 401 over the relay is not revoked", path: .cellular,
                results: [relay: .unauthorized], state: .cantReach, line: "Can't reach your computer. Same Wi-Fi?"),
            Row(name: "Old Mac: a bare 401 at the label's own address is revoked",
                results: [label: .unauthorized, relay: .unreachable], state: .revoked, line: "Unpaired"),
            Row(name: "421 misdirected: that route is dropped, nothing else", bonjour: true,
                results: [viaBonjour: .misdirected, label: ok, relay: ok], state: .connected(label)),
        ]
        for row in rows {
            let prober = FakeProber()
            for (route, result) in row.results { prober.set(route, result) }
            let relayStatus = FakeRelay(row.relayCode)
            let reach = reach(prober, relayStatus, pairing: row.pairing, path: row.path, bonjour: row.bonjour ? [bonjourMac] : [])
            await reach.round()
            XCTAssertEqual(reach.state, row.state, row.name)
            XCTAssertEqual(reach.state.line("Studio"), row.line, row.name)
            XCTAssertEqual(reach.state.endsPairing, [.revoked, .newKey].contains(reach.state), "\(row.name): Forget offered")
            if !row.path.local {
                XCTAssertFalse(prober.asked.contains { !$0.isRelay }, "\(row.name): a Wi-Fi route dialled off Wi-Fi")
            }
            if case .connected(let route) = row.state { XCTAssertEqual(reach.book.routes.first, route, row.name) }
        }
    }

    // MARK: Timing: the 300 ms grace

    func testWiFiWinsWithinTheGraceOfTheRelay() async {
        let prober = FakeProber()
        prober.set(relay, ok, after: 0.01)
        prober.set(label, ok, after: 0.2)
        let reach = reach(prober)
        var seen: [ReachState] = []
        reach.onState = { seen.append($0) }
        await reach.round()
        XCTAssertEqual(seen.first { $0.connected }, .connected(label), "the relay was used before the Wi-Fi's grace ran out")
        XCTAssertEqual(reach.verified, [label, relay])
    }

    func testRelayFirstWhenTheWiFiIsSlowThenTheWiFiTakesOver() async {
        let prober = FakeProber()
        prober.set(relay, ok, after: 0.01)
        prober.set(label, ok, after: 0.8)
        let reach = reach(prober)
        var seen: [ReachState] = []
        reach.onState = { seen.append($0) }
        await reach.round()
        XCTAssertEqual(seen.filter(\.connected), [.connected(relay), .connected(label)])
        XCTAssertEqual(reach.book.routes, [label, relay], "new connections take the Wi-Fi once it verified")
    }

    func testRelayWaitsOnlyForWiFiRoutesStillOut() async {
        let prober = FakeProber()
        prober.set(label, .unreachable, after: 0.01)
        prober.set(relay, ok, after: 0.05)
        let reach = reach(prober)
        let start = Date()
        await reach.round()
        XCTAssertEqual(reach.state, .connected(relay))
        XCTAssertLessThan(Date().timeIntervalSince(start), 0.25, "nothing left to wait for, the relay goes at once")
    }

    // MARK: Paths and Bonjour

    func testWiFiToCellularClosesTunnelsOnTheLostInterfaceAndMovesToTheRelay() async {
        let prober = FakeProber([label: (ok, 0.01), relay: (ok, 0.01)])
        let reach = reach(prober)
        await reach.round()
        XCTAssertEqual(reach.state, .connected(label))
        var lost: [Set<String>?] = []
        reach.onPathLost = { lost.append($0) }
        reach.pathChanged(.cellular)
        XCTAssertEqual(lost, [["pdp_ip0"]], "tunnels not on cellular's interface close at once")
        XCTAssertEqual(reach.book.routes, [relay], "no new connection dials the Wi-Fi route on cellular")
        await reach.round()
        XCTAssertEqual(reach.state, .connected(relay))
        // And back to the Wi-Fi.
        reach.pathChanged(.wifi)
        await reach.round()
        XCTAssertEqual(reach.state, .connected(label))
        XCTAssertEqual(reach.book.routes.first, label)
    }

    func testARoundStillOutWhenTheNetworkGoesSaysNothing() async {
        let reach = reach(FakeProber([label: (ok, 0.2), relay: (ok, 0.2)]))
        async let round: Void = reach.round()
        try? await Task.sleep(nanoseconds: 50_000_000)
        reach.pathChanged(.none)
        await round
        XCTAssertEqual(reach.state, .offline)
        XCTAssertTrue(reach.book.routes.isEmpty)
    }

    func testNoNetworkClosesEveryTunnel() async {
        let reach = reach(FakeProber([label: (ok, 0.01)]))
        await reach.round()
        var lost: [Set<String>?] = []
        reach.onPathLost = { lost.append($0) }
        reach.pathChanged(.none)
        XCTAssertEqual(lost, [nil])
        XCTAssertEqual(reach.state, .offline)
        XCTAssertTrue(reach.book.routes.isEmpty)
    }

    func testBonjourDropAndAddFollowTheMac() async {
        let prober = FakeProber([viaBonjour: (ok, 0.01)])
        let reach = reach(prober, pairing: Self.legacy, bonjour: [bonjourMac])
        await reach.round()
        XCTAssertEqual(reach.state, .connected(viaBonjour))
        reach.bonjourChanged([])
        XCTAssertFalse(reach.candidates().contains(viaBonjour))
        await reach.round()
        XCTAssertEqual(reach.state, .cantReach)
        let next = Route.direct(bonjourOther)
        prober.set(next, ok)
        reach.bonjourChanged([bonjourOther])
        await reach.round()
        XCTAssertEqual(reach.state, .connected(next))
    }

    func testCandidatesFromEverySourceWifiFirstRelayLast() {
        var pairing = Self.relayed
        pairing.lan = ["192.168.1.99", "fd00::9"]
        pairing.doorPort = 8851
        pairing.last = "192.168.1.99"
        pairing.learnedRelay = URL(string: "wss://new.example/v1")!
        let reach = reach(FakeProber(), pairing: pairing, bonjour: [bonjourMac])
        XCTAssertEqual(reach.candidates(), [
            viaBonjour, .direct("192.168.1.99", 8851), .direct("fd00::9", 8851), label,
            .relay(URL(string: "wss://new.example/v1")!),
        ])
        reach.pathChanged(.cellular)
        XCTAssertEqual(reach.candidates(), [.relay(URL(string: "wss://new.example/v1")!)])
    }

    func testUnverifiedWiFiCandidatesNeverCarryThePage() async {
        let reach = reach(FakeProber([viaBonjour: (.unauthorized, 0.01)]), bonjour: [bonjourMac])
        await reach.round()
        XCTAssertEqual(reach.state, .cantReach)
        XCTAssertEqual(reach.book.routes, [label, relay], "only the label's own address and the relay, as before")
    }

    func testBonjourTXTMatchesOnlyThisKeysPrefix() {
        let prefix = String(Self.fp.prefix(16))
        let mine = NWTXTRecord(["v": "1", "fp": prefix])
        XCTAssertTrue(BonjourWatch.matches(.bonjour(mine), prefix: prefix))
        XCTAssertFalse(BonjourWatch.matches(.bonjour(NWTXTRecord(["v": "1", "fp": "AAAAAAAAAAAAAAAA"])), prefix: prefix))
        XCTAssertFalse(BonjourWatch.matches(.bonjour(NWTXTRecord(["v": "2", "fp": prefix])), prefix: prefix))
        XCTAssertFalse(BonjourWatch.matches(.none, prefix: prefix))
    }

    // MARK: Learning routes

    func testTheIPhoneLearnsTheRelayOnItsFirstAnswerAndKeepsItsLabel() async throws {
        let answer = SessionAnswer(name: "Studio", lan: ["192.168.1.99"], port: 8851, relay: Self.relayURL)
        let prober = FakeProber([viaBonjour: (.verified(ProbeAnswer(answer: answer, address: "192.168.1.99")), 0.01)])
        let reach = reach(prober, pairing: Self.legacy, bonjour: [bonjourMac])
        var learned: Pairing?
        reach.onVerified = { probe, _ in learned = Self.legacy.learning(probe.answer!, verifiedAt: probe.address) }
        await reach.round()
        let next = try XCTUnwrap(learned)
        XCTAssertEqual(next.host, "192.168.1.98", "the label never changes")
        XCTAssertEqual(next.port, 8851)
        XCTAssertEqual(next.token, "tok")
        XCTAssertEqual(next.identity, Self.legacy.identity)
        XCTAssertNil(next.relay, "the QR's relay field stays empty, so an older app keeps its web data store")
        XCTAssertEqual(next.learnedRelay, Self.relayURL)
        XCTAssertEqual(next.relayRoute, Self.relayURL)
        XCTAssertEqual(next.lan, ["192.168.1.99"])
        XCTAssertEqual(next.last, "192.168.1.99")
        XCTAssertNil(next.learning(answer, verifiedAt: "192.168.1.99"), "the same answer twice changes nothing")
        // From then on the relay is a candidate: away from home it works.
        reach.update(next)
        reach.pathChanged(.cellular)
        XCTAssertEqual(reach.candidates(), [.relay(Self.relayURL)])
    }

    func testAnOlderMacsAnswerChangesNothing() {
        XCTAssertNil(Self.relayed.learning(SessionAnswer(), verifiedAt: nil))
        XCTAssertNil(Self.relayed.learning(SessionAnswer(relay: Self.relayURL), verifiedAt: nil))
    }

    func testAnUpdateWithAnotherIdentityIsIgnored() {
        let reach = reach(FakeProber())
        var other = Self.relayed
        other.deviceID = "someone-else"
        other.lan = ["10.0.0.9"]
        reach.update(other)
        XCTAssertNil(reach.pairing.lan)
    }

    // MARK: The loop

    func testTheLoopRetriesFastWhileAwayAndSettlesWhenConnected() async throws {
        let prober = FakeProber([label: (.unreachable, 0.001), relay: (.unreachable, 0.001)])
        var timing = Reach.Timing()
        timing.retry = 0.05
        timing.retryMax = 0.1
        timing.connected = 10
        timing.gap = 0
        let reach = Reach(pairing: Self.relayed, prober: prober, relayStatus: FakeRelay(), timing: timing)
        reach.start()
        defer { reach.stop() }
        try await Task.sleep(nanoseconds: 500_000_000)
        let away = reach.rounds
        XCTAssertGreaterThanOrEqual(away, 4, "every 3 s easing to 10 s while not connected (scaled)")
        prober.set(label, ok, after: 0.001)
        reach.look()
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(reach.state, .connected(label))
        let settled = reach.rounds
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(reach.rounds, settled, "connected: the next look is 30 s away (scaled)")
        reach.look()
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(reach.rounds, settled + 1, "an event looks at once")
    }

    func testAFailedTunnelLooksOnlyWhileConnected() async throws {
        let prober = FakeProber([label: (.unreachable, 0.001), relay: (.unreachable, 0.001)])
        var timing = Reach.Timing()
        timing.retry = 0.3
        timing.retryMax = 0.3
        timing.gap = 0
        let reach = Reach(pairing: Self.relayed, prober: prober, relayStatus: FakeRelay(530), timing: timing)
        reach.start()
        defer { reach.stop() }
        try await Task.sleep(nanoseconds: 100_000_000)
        let before = reach.rounds
        for _ in 0..<5 { reach.tunnelFailed() }
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(reach.rounds, before, "an asleep Mac isn't asked again for every page retry")
        prober.set(label, ok, after: 0.001)
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertEqual(reach.state, .connected(label))
        let connected = reach.rounds
        prober.set(label, .unreachable, after: 0.001)
        reach.tunnelFailed()
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(reach.rounds, connected + 1, "the route under the page failed: look now")
    }

    func testRevokedStopsLooking() async throws {
        var timing = Reach.Timing()
        timing.retry = 0.02
        timing.gap = 0
        let reach = Reach(pairing: Self.relayed, prober: FakeProber([label: (.revoked, 0.001)]), relayStatus: FakeRelay(),
                          timing: timing)
        reach.start()
        defer { reach.stop() }
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(reach.state, .revoked)
        XCTAssertEqual(reach.rounds, 1)
    }

    func testTheRelaysStatusIsReadOnlyWhenItsWebSocketFailed() async {
        let status = FakeRelay(530)
        let reach = self.reach(FakeProber([label: (ok, 0.01), relay: (.unreachable, 0.01)]), status)
        await reach.round()
        XCTAssertEqual(status.asked, 0, "connected: no reason to ask")
        let away = self.reach(FakeProber([relay: (.wrongKey, 0.01)]), status, path: .cellular)
        await away.round()
        XCTAssertEqual(status.asked, 0, "a wrong key is said as such, not read from the relay")
    }
}
