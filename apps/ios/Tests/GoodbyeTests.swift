import XCTest

@testable import Fire

/// Forgetting, from either side: nothing stays on the phone, and the Mac is told until it has heard it.
@MainActor
final class GoodbyeTests: XCTestCase {
    // A documentation address (192.0.2.0/24): nothing answers there.
    private let studio = Pairing(host: "192.0.2.1", port: 8851, fingerprint: ReachTests.fp, token: "tok", deviceID: "dev", name: "Studio")
    private var label: Route { .direct("192.0.2.1", 8851) }
    private var saved: Pairing?

    override func setUp() {
        saved = Vault.pairing
        Vault.letGo = []
    }

    override func tearDown() {
        Vault.pairing = saved
        Vault.letGo = []
        Goodbyes.shared.look()
    }

    private func until(_ seconds: TimeInterval = 5, _ done: () -> Bool) async {
        let end = Date().addingTimeInterval(seconds)
        while !done(), Date() < end { try? await Task.sleep(nanoseconds: 20_000_000) }
    }

    func testTheMacIsToldOnceItCanBeReached() async {
        let prober = FakeProber()
        let goodbyes = Goodbyes(prober: prober)
        goodbyes.say(studio)
        await until { !prober.asked.isEmpty }
        XCTAssertEqual(Vault.letGo.map(\.pairing), [studio], "out of reach: kept for later")
        prober.set(label, .verified(ProbeAnswer()))
        await until(10) { Vault.letGo.isEmpty }
        XCTAssertEqual(Vault.letGo, [])
    }

    /// The next start of the app, and a Mac that doesn't know the pairing any more.
    func testALaterStartTellsItAndUnknownThereIsDoneToo() async {
        Vault.letGo = [LetGo(pairing: studio, since: Date())]
        let goodbyes = Goodbyes(prober: FakeProber([label: (.revoked, 0.01)]))
        goodbyes.look()
        await until { Vault.letGo.isEmpty }
        XCTAssertEqual(Vault.letGo, [])
    }

    func testAfterThirtyDaysItIsGivenUp() {
        Vault.letGo = [LetGo(pairing: studio, since: Date().addingTimeInterval(-Goodbyes.days - 1))]
        Goodbyes(prober: FakeProber()).look()
        XCTAssertEqual(Vault.letGo, [])
    }

    /// Removed on the Mac: the screen keeps its "Unpaired", and the phone has nothing left to look for at its next start.
    func testRemovedOnTheMacIsOverForGood() {
        XCTAssertTrue(Vault.savePairing(studio))
        let phone = Phone(pairing: studio)
        phone.revoked(studio)
        XCTAssertNil(Vault.pairing)
        XCTAssertEqual(phone.pairing, studio)
        XCTAssertNil(Phone().pairing, "the next start")
        XCTAssertEqual(UIApplication.shared.shortcutItems ?? [], [])
        XCTAssertEqual(Vault.letGo.map(\.pairing), [studio])
        phone.forget()  // Pair again
        XCTAssertNil(phone.pairing)
        XCTAssertEqual(Vault.letGo.count, 1)
    }

    /// Replace is a goodbye to the computer it replaces, and to no other.
    func testReplacedTellsTheOldComputerOnly() {
        let phone = Phone(pairing: studio)
        phone.replaced(nil, by: studio)
        var again = studio
        again.token = "new"
        phone.replaced(studio, by: again)
        XCTAssertEqual(Vault.letGo, [], "the same computer again")
        var other = studio
        other.fingerprint = String(ReachTests.fp.reversed())
        phone.replaced(studio, by: other)
        XCTAssertEqual(Vault.letGo.map(\.pairing), [studio])
    }

    /// A pairing that took its place meanwhile stays.
    func testAnOlderPairingsEndLeavesTheNewOneAlone() {
        var next = studio
        next.token = "new"
        XCTAssertTrue(Vault.savePairing(next))
        Phone(pairing: next).revoked(studio)
        XCTAssertEqual(Vault.pairing, next)
        XCTAssertEqual(Vault.letGo, [])
    }
}
