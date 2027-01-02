import XCTest

@testable import Fire

/// Notifications with Fire closed: nothing before the person turns them on, and nothing of them after.
@MainActor
final class NotifyTests: XCTestCase {
    private let studio = Pairing(host: "192.0.2.1", port: 8851, fingerprint: ReachTests.fp, token: "tok", deviceID: "dev", name: "Studio")
    private var saved: (Pairing?, Notify.On?)

    override func setUp() {
        saved = (Vault.pairing, Vault.notify)
        Vault.pairing = studio
        Vault.notify = nil
    }

    override func tearDown() {
        (Vault.pairing, Vault.notify) = saved
        Vault.letGo = []
    }

    func testNoAddressUntilItIsOnAndOnlyForItsPairing() {
        XCTAssertNil(Notify.address(for: studio))
        Notify.shared.registered(Data([1, 2]))  // iOS may say it at any time: it is kept only while on
        XCTAssertNil(Vault.notify)
        Vault.notify = Notify.On(token: "tok")
        XCTAssertNil(Notify.address(for: studio))
        Notify.shared.registered(Data([0xab, 0x01]))
        XCTAssertEqual(Notify.address(for: studio), "ab01")
        var other = studio
        other.token = "another"
        XCTAssertNil(Notify.address(for: other))
    }

    func testTurningItOffSaysSoAtOnce() async {
        Vault.notify = Notify.On(token: "tok", address: "ab01")
        var looked = 0
        Notify.shared.look = { looked += 1 }
        defer { Notify.shared.look = {} }
        let said = await Notify.shared.answer("off") as? [String: Bool]
        XCTAssertEqual(said?["on"], false)
        XCTAssertNil(Vault.notify)
        XCTAssertEqual(looked, 1)
    }

    func testForgetAndAnotherPairingEndIt() {
        Vault.notify = Notify.On(token: "tok", address: "ab01")
        Notify.shared.paired()
        XCTAssertNotNil(Vault.notify, "the same pairing keeps it")
        Phone(pairing: studio).forget()
        XCTAssertNil(Vault.notify)
        Vault.notify = Notify.On(token: "tok", address: "ab01")
        var next = studio
        next.token = "next"
        Vault.pairing = next
        Notify.shared.paired()
        XCTAssertNil(Vault.notify)
    }

    func testOnlyAWholeNumberIsTaken() {
        let number = String(repeating: "0a", count: 16)
        XCTAssertEqual(Notify.number(["number": number, "aps": [:] as [String: Any]]), number)
        for bad in ["", "0a", number.uppercased(), number + "0", "../" + number.dropLast(3)] {
            XCTAssertNil(Notify.number(["number": bad]), bad)
        }
        XCTAssertNil(Notify.number([:]))
    }
}
