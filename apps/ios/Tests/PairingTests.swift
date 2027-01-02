import Security
import SwiftUI
import XCTest

@testable import Fire

final class PairingTests: XCTestCase {
    func testLinkParses() throws {
        let link = try XCTUnwrap(PairingLink(URL(string: "firephone://pair?v=1&h=192.168.1.98&p=8851&fp=abc_-x&t=T0k&n=Studio%20Mac")!))
        XCTAssertEqual(link.host, "192.168.1.98")
        XCTAssertEqual(link.port, 8851)
        XCTAssertEqual(link.fingerprint, "abc_-x")
        XCTAssertEqual(link.ticket, "T0k")
        XCTAssertEqual(link.name, "Studio Mac")
        let door = try XCTUnwrap(PairingLink(URL(string: "firephone://pair?v=1&h=a&p=1&fp=x&t=y&n=Studio%E2%80%99s+Mac")!))
        XCTAssertEqual(door.name, "Studio’s Mac")
    }

    func testLinkRefusesOtherVersionsAndMissingParts() {
        XCTAssertNil(PairingLink(URL(string: "firephone://pair?v=2&h=a&p=1&fp=x&t=y")!))
        XCTAssertNil(PairingLink(URL(string: "firephone://pair?v=1&h=a&p=1&fp=x")!))
        XCTAssertNil(PairingLink(URL(string: "firephone://pair?v=1&h=a&p=99999&fp=x&t=y")!))
        XCTAssertNil(PairingLink(URL(string: "https://pair?v=1&h=a&p=1&fp=x&t=y")!))
        XCTAssertNotNil(PairingLink(text: "  firephone://pair?v=1&h=a&p=1&fp=x&t=y\n"))
    }

    /// The pin is SHA-256 of the leaf's SubjectPublicKeyInfo, as `openssl x509 -pubkey | openssl pkey -pubin -outform der` hashes it.
    func testPinMatchesOpenSSLsSPKIHash() throws {
        for (der, pin) in [
            (
                "MIIBbDCCAROgAwIBAgIUD9TE/wwqnSzuxkCzAu4dCczul10wCgYIKoZIzj0EAwIwFDESMBAGA1UEAwwJRmlyZSB0ZXN0MB4XDTI2"
                    + "MTEyNTIwMjEwMFoXDTI2MTIyNTIwMjEwMFowFDESMBAGA1UEAwwJRmlyZSB0ZXN0MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE"
                    + "/tKCAo1s+eU8A9ZGhzW/R1r0I1ivx0Ww9iWRrXxuDrG6T/dMPzqHkidahwxO6S4ZDjaa2yr4YQMf3anms/VD3qNDMEEwHQYDVR0O"
                    + "BBYEFHaL0zzP3JzFvMEn6fOlMMqd7fx4MA8GA1UdEwEB/wQFMAMBAf8wDwYDVR0RBAgwBocEwKgBYjAKBggqhkjOPQQDAgNHADBE"
                    + "AiBPkz9Ei7MZx/T8gqyE0v/2mZ6y13O73nh5js/5CLetngIgL8OQQ7PoC5XHhILvBIBjWXY24pvW6/3WrLgaeHg3vWo=",
                "qlflWTz5RHRoPk9Ao9F4UNBNqo-4PvQxI-vLPKG1amk"
            ),
            (
                "MIIC6DCCAdCgAwIBAgIUdszovuZ71Jf6scU3ZpD/mBg7A2EwDQYJKoZIhvcNAQELBQAwFDESMBAGA1UEAwwJRmlyZSB0ZXN0MB4X"
                    + "DTI2MTEyNTIwMjEwMFoXDTI2MTIyNTIwMjEwMFowFDESMBAGA1UEAwwJRmlyZSB0ZXN0MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A"
                    + "MIIBCgKCAQEA3e+Nx+tBhwk9/cK9etQs+b2XQYVrWP4hnP5tunSdr9GemV+2ySOWy1UzY+9WwhLq9PY+FLf2cfqCxyI/EZz9dfwc"
                    + "Qg9BoFpZstKOp7lxW0nI4Stp38LszLKohPyc9WasysNFFSHfhnx6G6axFzBMjq48SghvRIk/9vwVLrmAKycxfU2DMG/16VJOkk8B"
                    + "HF5m93bMBJEd5F/8tPQB/nxzX3vN8SyZF1AQeSO0zgCZn6S4+a0zMVFsMsaFwxBKp6Ai+4P2SHM34dAa/UwCS++62WrIDl1KOLZc"
                    + "htTkb58cSn0CC+J4c53pv3bln80belLvqLQMq1XOBak6vaTCzApLyQIDAQABozIwMDAdBgNVHQ4EFgQUv/BzBCZfs0G8hXym1t8I"
                    + "cCjoFeAwDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEAHehABHL1Y6M0JMFtKh/yuLVpm0hJbwG1knEyfB9h3582"
                    + "XiilT9Hto1ZE7WV9ifFRx0oITyFZR1bYnXJjLsvrBGF6Olstuc+t/i7vgmABSiJ+PW8wWB7GdAQddKNW3dBpxqmOgE17dQggeodS"
                    + "3aAxp2g9U3qmaDR+pfK98/qecD2MX6VlAgkHh0/0qDzW0LTMyDObJIf9cy+Y+AShCpiV3DOItrPkKRZJEkkr9HTIXZY+TD/R5U6x"
                    + "tJ+/cBHUThhVOBAed7OWbHgysoI+Ft68Fz19W4QU6W9lU09NXEDgagR3DfcrbzNw2CWaPpEjJVuadwG0EctGaM9BywVJx7sifQ==",
                "Sp2b7oo57Pbk4TA2Eo3MR2MaW0seoxtIz40n9g_LeF4"
            ),
        ] {
            let cert = try XCTUnwrap(SecCertificateCreateWithData(nil, Data(base64Encoded: der)! as CFData))
            XCTAssertEqual(Pin.fingerprints(of: cert).first, pin)
            XCTAssertTrue(Pin.fingerprints(of: cert).contains(Pin.normalize(pin + "=")))
        }
    }

    /// Over Fire's page a failed pairing is a passing note, whatever failed; the next code is taken while it shows.
    @MainActor func testAFailedCodeLeavesANoteThatPassesAndTakesTheNextOne() async throws {
        let paired = Pairing(host: "h", port: 1, fingerprint: "f", token: "t", deviceID: "d", name: "n")
        let phone = Phone(pairing: paired, noteSeconds: 1)
        phone.open(URL(string: "firephone://nothing")!)
        XCTAssertEqual(phone.pairLine, "That is not a Fire code.")
        try await Task.sleep(nanoseconds: 1_500_000_000)
        XCTAssertNil(phone.pairLine, "it covers Pair again for as long as it stands")

        // Nothing answers on port 1 of this machine.
        let link = try XCTUnwrap(PairingLink(text: "firephone://pair?v=1&h=127.0.0.1&p=1&fp=x&t=y&n=Studio"))
        await phone.pair(link)
        XCTAssertEqual(phone.pairLine, "Can't reach the new computer.")
        XCTAssertFalse(phone.pairingInFlight, "a new code is taken at once")
        try await Task.sleep(nanoseconds: 1_500_000_000)
        XCTAssertNil(phone.pairLine)

        let unpaired = Phone(pairing: nil, noteSeconds: 0.1)
        unpaired.demo = true
        await unpaired.pair(link)
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(unpaired.pairLine, "Can't reach your computer. Same Wi-Fi?", "the pairing screen keeps its line")
        unpaired.open(URL(string: "firephone://nothing")!)
        XCTAssertFalse(unpaired.demo, "a code is answered on the pairing screen")
        XCTAssertEqual(unpaired.pairLine, "That is not a Fire code.")
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertNil(unpaired.pairLine, "another code's line gives way to what to do")
    }

    /// A code that comes while an older one is still being tried takes its place, and says how it ended.
    @MainActor func testANewerCodeTakesTheOlderOnesPlace() async throws {
        let phone = Phone(pairing: nil, noteSeconds: 0.1)
        // A documentation address never answers; nothing answers on port 1 of this machine.
        let dead = try XCTUnwrap(PairingLink(text: "firephone://pair?v=1&h=192.0.2.1&p=8851&fp=x&t=y&n=Gone"))
        let next = try XCTUnwrap(PairingLink(text: "firephone://pair?v=1&h=127.0.0.1&p=1&fp=x&t=z&n=Studio"))
        let began = Date()
        let older = Task { await phone.pair(dead) }
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertTrue(phone.pairingInFlight)
        XCTAssertEqual(phone.codeBeingTried, dead)
        await phone.pair(next)
        XCTAssertEqual(phone.pairLine, "Pairing…", "one line until the newest has ended")
        try await Task.sleep(nanoseconds: 1_000_000_000)
        XCTAssertEqual(phone.codeBeingTried, next, "the dead one held the phone")
        await older.value
        XCTAssertLessThan(Date().timeIntervalSince(began), 20)
        XCTAssertFalse(phone.pairingInFlight)
        XCTAssertEqual(phone.pairLine, "Can't reach your computer. Same Wi-Fi?")
    }

    /// Any page can send a pairing link: the computer paired is given up only after a yes.
    @MainActor func testAnotherComputersCodeAsksBeforeItReplacesTheOnePaired() async throws {
        let paired = Pairing(host: "h", port: 1, fingerprint: "f_-", token: "t", deviceID: "d", name: "Studio")
        // Nothing answers on port 1 of this machine.
        let other = URL(string: "firephone://pair?v=1&h=127.0.0.1&p=1&fp=x&t=y&n=Laptop")!
        let same = URL(string: "firephone://pair?v=1&h=127.0.0.1&p=1&fp=f/%2B=&t=y&n=Laptop")!
        func began(_ phone: Phone) async throws -> Bool {
            try await Task.sleep(nanoseconds: 200_000_000)
            return phone.pairingInFlight
        }

        let phone = Phone(pairing: paired, noteSeconds: 0.1)
        phone.open(other)
        var tried = try await began(phone)
        XCTAssertFalse(tried, "it pairs without a word")
        XCTAssertTrue(phone.askingToReplace)

        // Cancel: iOS puts the question away, and nothing else happens.
        phone.askingToReplace = false
        tried = try await began(phone)
        XCTAssertFalse(tried)
        XCTAssertNil(phone.pairLine)
        XCTAssertEqual(phone.pairing, paired)

        // The camera's way, and Replace.
        phone.take(try XCTUnwrap(PairingLink(other)))
        XCTAssertTrue(phone.askingToReplace)
        phone.askingToReplace = false
        phone.replace()
        tried = try await began(phone)
        XCTAssertTrue(tried)
        XCTAssertEqual(phone.codeBeingTried, PairingLink(other))

        // The computer already paired, and a phone with none (the demo's too): no question.
        for (pairing, url, demo) in [(paired, same, false), (nil, other, false), (nil, other, true)] {
            let phone = Phone(pairing: pairing, noteSeconds: 0.1)
            phone.demo = demo
            phone.open(url)
            tried = try await began(phone)
            XCTAssertTrue(tried)
            XCTAssertFalse(phone.askingToReplace)
        }
    }

    /// The question as iOS shows it: the name, Replace and Cancel, and no sentence.
    @MainActor func testTheQuestionSaysOnlyWhatIsReplaced() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.lazy.compactMap { $0 as? UIWindowScene }.first)
        let phone = Phone(pairing: Pairing(host: "127.0.0.1", port: 1, fingerprint: "f", token: "t", deviceID: "d", name: "Studio"))
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: Root().environmentObject(phone))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await Task.sleep(nanoseconds: 500_000_000)
        phone.open(URL(string: "firephone://pair?v=1&h=127.0.0.1&p=1&fp=x&t=y&n=Laptop")!)
        try await Task.sleep(nanoseconds: 1_000_000_000)
        let question = try XCTUnwrap(window.rootViewController?.presentedViewController as? UIAlertController)
        XCTAssertEqual(question.title, "Replace Studio?")
        XCTAssertNil(question.message)
        XCTAssertEqual(question.actions.map(\.title), ["Replace", "Cancel"])
        XCTAssertEqual(question.actions.map(\.style), [.destructive, .cancel])
    }

    /// What iOS says of the camera, and the way on for each.
    @MainActor func testEveryAnswerAboutTheCameraHasItsOwnLine() {
        XCTAssertEqual(Eye(.notDetermined, device: true), .ask)
        XCTAssertEqual(Eye(.authorized, device: true), .on)
        XCTAssertEqual(Eye(.notDetermined, device: false), .none)
        for device in [true, false] {
            XCTAssertEqual(Eye(.denied, device: device), .refused)
            XCTAssertEqual(Eye(.restricted, device: device), .blocked)
        }
    }

    /// Every line of the pairing screen stands on one line of the smallest iPhone, a button beside it included.
    @MainActor func testEveryPairingLineFitsTheSmallestIPhone() throws {
        let type: CGFloat = 10, room: CGFloat = 375 - 32  // the splash's own on an iPhone SE
        let font = try XCTUnwrap(UIFont(name: "Syne-Medium", size: type)), body = UIFont.fire(FireLook.Letter.body)
        XCTAssertEqual(body.fontName, "DMSans-Regular")
        func width(_ text: String) -> CGFloat { (text as NSString).size(withAttributes: [.font: body]).width }
        func button(_ text: String) -> CGFloat { (text.uppercased() as NSString).size(withAttributes: [.font: font, .kern: type * 0.18]).width + type * 0.18 }
        let failures: [Door.Failure] = [.ticketUsed, .ticketExpired, .wrongMac, .unreachable, .revoked, .unauthorized, .misdirected, .refused("500")]
        let alone = [Eye.ask.line, Eye.blocked.line, "Pairing…", "That is not a Fire code."] + failures.flatMap { [Phone.words($0, paired: false), Phone.words($0, paired: true)] }
        for line in alone { XCTAssertLessThanOrEqual(width(line), room, line) }
        for line in [Eye.refused.line, "Local network is off."] { XCTAssertLessThanOrEqual(width(line) + 12 + button("Settings") + 28, room, line) }
    }

    /// Only a second line asks the page for room.
    func testALineGrowsByWholeLinesOnly() {
        let one = UIFont.fire(FireLook.Letter.body).lineHeight, line = FireLook.Letter.bodyLine
        for height in [0, one, one.rounded(.up), one + 1] { XCTAssertEqual(LineGrowth.over(height), 0) }
        XCTAssertEqual(LineGrowth.over((one + line).rounded(.up)), line)
    }

    func testTheCameraReadsTheSameCodeAgainOnceItWasPointedAway() {
        var seen = Seen()
        let start = Date()
        XCTAssertTrue(seen.anew("a", at: start))
        for beat in 1...50 { XCTAssertFalse(seen.anew("a", at: start.addingTimeInterval(Double(beat) / 10))) }
        XCTAssertTrue(seen.anew("a", at: start.addingTimeInterval(5 + Seen.gone + 0.1)))
        XCTAssertTrue(seen.anew("b", at: start.addingTimeInterval(7.2)))
    }

    /// Apple refuses an upload that keeps settings without saying why.
    func testTheAppCarriesApplesPrivacyManifest() throws {
        let file = try XCTUnwrap(Bundle.main.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"))
        let said = try XCTUnwrap(NSDictionary(contentsOf: file))
        XCTAssertEqual(said["NSPrivacyTracking"] as? Bool, false)
        let kinds = try XCTUnwrap(said["NSPrivacyAccessedAPITypes"] as? [[String: Any]])
        XCTAssertEqual(kinds.first?["NSPrivacyAccessedAPIType"] as? String, "NSPrivacyAccessedAPICategoryUserDefaults")
        XCTAssertEqual(kinds.first?["NSPrivacyAccessedAPITypeReasons"] as? [String], ["CA92.1"])
    }

    func testRelayRequiresASealedVersionedRoute() throws {
        let base = "firephone://pair?v=1&h=10.0.0.1&p=8851&fp=f&t=t"
        XCTAssertNil(try XCTUnwrap(PairingLink(text: base)).relay)
        let link = try XCTUnwrap(PairingLink(text: base + "&relay=wss://relay.example/v1"))
        XCTAssertEqual(link.relay?.absoluteString, "wss://relay.example/v1")
        for invalid in ["ws://relay.example/v1", "wss://relay.example/v2", "wss://user@relay.example/v1"] {
            XCTAssertNil(PairingLink(text: base + "&relay=" + invalid))
        }
    }

    func testPairingKeepsTheContractKeys() throws {
        let pairing = Pairing(host: "h", port: 1, fingerprint: "f", token: "t", deviceID: "d", name: "n")
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(pairing)) as? [String: Any])
        XCTAssertEqual(Set(json.keys), ["h", "p", "fp", "token", "device_id", "n"])
        XCTAssertEqual(pairing.origin.absoluteString, "https://h:1/")
    }

    func testAnIPv6LabelMakesAURL() {
        let pairing = Pairing(host: "fd00::9", port: 8851, fingerprint: "f", token: "t", deviceID: "d", name: "n")
        XCTAssertEqual(pairing.origin.absoluteString, "https://[fd00::9]:8851/")
        XCTAssertEqual(pairing.authority, "[fd00::9]:8851")
    }
}

/// The Keychain record across app versions: old records decode unchanged, new ones still read in the shipped app.
final class KeychainRecordTests: XCTestCase {
    /// The record as the first shipped app (before relays) wrote it.
    let legacyJSON = #"{"h":"192.168.1.98","p":8851,"fp":"qlflWTz5RHRoPk9Ao9F4UNBNqo-4PvQxI-vLPKG1amk","token":"tok","device_id":"dev","n":"Studio"}"#
    /// The record as the first relay build wrote it, slashes escaped as JSONEncoder does.
    let relayJSON = #"{"h":"192.168.1.98","p":8851,"fp":"qlflWTz5RHRoPk9Ao9F4UNBNqo-4PvQxI-vLPKG1amk","relay":"wss:\/\/relay.example\/v1","token":"tok","device_id":"dev","n":"Studio"}"#

    /// The shipped app's own struct, to prove it still reads what this build writes.
    struct ShippedPairing: Codable {
        var host: String
        var port: Int
        var fingerprint: String
        var token: String
        var deviceID: String
        var name: String
        var relay: URL?

        enum CodingKeys: String, CodingKey {
            case host = "h"
            case port = "p"
            case fingerprint = "fp"
            case relay, token
            case deviceID = "device_id"
            case name = "n"
        }
    }

    func testLegacyRecordDecodesUnchanged() throws {
        let pairing = try JSONDecoder().decode(Pairing.self, from: Data(legacyJSON.utf8))
        XCTAssertEqual(pairing.host, "192.168.1.98")
        XCTAssertEqual(pairing.port, 8851)
        XCTAssertEqual(pairing.token, "tok")
        XCTAssertEqual(pairing.deviceID, "dev")
        XCTAssertNil(pairing.relay)
        XCTAssertNil(pairing.relayRoute)
        XCTAssertNil(pairing.lan)
        XCTAssertNil(pairing.store)
        XCTAssertEqual(pairing.authority, "192.168.1.98:8851")
        XCTAssertEqual(pairing.origin.absoluteString, "https://192.168.1.98:8851/")
    }

    func testRelayRecordDecodes() throws {
        let pairing = try JSONDecoder().decode(Pairing.self, from: Data(relayJSON.utf8))
        XCTAssertEqual(pairing.relay?.absoluteString, "wss://relay.example/v1")
        XCTAssertEqual(pairing.relayRoute, pairing.relay)
    }

    func testANewRecordStillReadsInTheShippedAppWithTheSameStore() throws {
        var pairing = try JSONDecoder().decode(Pairing.self, from: Data(legacyJSON.utf8))
        pairing.learnedRelay = URL(string: "wss://relay.example/v1")
        pairing.lan = ["192.168.1.99"]
        pairing.doorPort = 8851
        pairing.last = "192.168.1.99"
        let data = try JSONEncoder().encode(pairing)
        let shipped = try JSONDecoder().decode(ShippedPairing.self, from: data)
        XCTAssertNil(shipped.relay, "the shipped app picks its web data store by relay: it must stay empty")
        XCTAssertEqual(shipped.host, "192.168.1.98")
        XCTAssertEqual(shipped.token, "tok")
        XCTAssertEqual(try JSONDecoder().decode(Pairing.self, from: data), pairing)
    }

    func testIdentityIsTheKeyAndTheDevice() throws {
        let pairing = try JSONDecoder().decode(Pairing.self, from: Data(legacyJSON.utf8))
        var learned = pairing
        learned.name = "Studio Mac"
        learned.lan = ["10.0.0.2"]
        learned.learnedRelay = URL(string: "wss://relay.example/v1")
        XCTAssertEqual(learned.identity, pairing.identity)
        XCTAssertNotEqual(learned, pairing)
    }

    func testVaultSavesAndReadsBackInThePhonesKeychain() throws {
        let saved = Vault.pairing
        defer { Vault.pairing = saved }
        var pairing = try JSONDecoder().decode(Pairing.self, from: Data(legacyJSON.utf8))
        XCTAssertTrue(Vault.savePairing(pairing))
        XCTAssertEqual(Vault.pairing, pairing)
        pairing.lan = ["192.168.1.99"]
        XCTAssertTrue(Vault.savePairing(pairing))
        XCTAssertEqual(Vault.pairing?.lan, ["192.168.1.99"])
    }
}

final class SessionAnswerTests: XCTestCase {
    let pairing = Pairing(host: "192.168.1.98", port: 8851, fingerprint: "qlflWTz5RHRoPk9Ao9F4UNBNqo-4PvQxI-vLPKG1amk",
                          token: "tok", deviceID: "dev", name: "Studio")

    private func answer(_ json: String) -> SessionAnswer? { SessionAnswer(Data(json.utf8), pairing: pairing) }

    func testTheNewMacsAnswer() throws {
        let said = try XCTUnwrap(answer(#"""
            {"ok": true, "device_id": "dev", "name": "Studio Mac", "fp": "qlflWTz5RHRoPk9Ao9F4UNBNqo-4PvQxI-vLPKG1amk=",
             "port": 8851, "lan": ["192.168.1.99", "fe80::1", "not an address", "fd00::9"], "relay": "wss://r.example/v1"}
            """#))
        XCTAssertEqual(said.name, "Studio Mac")
        XCTAssertEqual(said.lan, ["192.168.1.99", "fd00::9"], "link-local and names are not dialled")
        XCTAssertEqual(said.port, 8851)
        XCTAssertEqual(said.relay?.absoluteString, "wss://r.example/v1")
    }

    func testOlderMacsAnswers() throws {
        XCTAssertEqual(answer(#"{"ok": true, "device_id": "dev"}"#), SessionAnswer())
        XCTAssertEqual(answer(#"{"ok": true, "device_id": "dev", "relay": "wss://r.example/v1"}"#)?.relay?.host, "r.example")
    }

    func testAnswersNotForThisPhoneOrKeyAreIgnored() {
        XCTAssertNil(answer(#"{"ok": true, "device_id": "other", "relay": "wss://r.example/v1"}"#))
        XCTAssertNil(answer(#"{"ok": true, "device_id": "dev", "fp": "AAAA", "relay": "wss://r.example/v1"}"#))
        XCTAssertNil(answer(#"{"ok": false, "device_id": "dev"}"#))
        XCTAssertNil(answer("not json"))
    }

    func testABadRelayIsDropped() {
        for bad in ["ws://r.example/v1", "wss://r.example/v2", "wss://u:p@r.example/v1", "wss://r.example/v1?x=1", "https://r.example/v1"] {
            XCTAssertNil(answer(#"{"ok": true, "device_id": "dev", "relay": "\#(bad)"}"#)?.relay, bad)
        }
    }
}
