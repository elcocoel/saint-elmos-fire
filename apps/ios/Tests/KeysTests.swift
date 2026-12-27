import GameController
import WebKit
import XCTest

@testable import Fire

/// The page hears of a real keyboard as it comes and goes, on an iPad only.
@MainActor
final class KeysTests: XCTestCase {
    func testThePageHearsOfTheKeyboard() async throws {
        let page = WKWebView()
        var there = true
        let keys = Keys { there }
        keys.page = page
        _ = try await page.evaluateJavaScript("window.heard = 0; addEventListener('fire:real-keyboard', () => heard += 1); true")
        let said = { try await page.evaluateJavaScript("document.documentElement.dataset.realKeyboard + ' ' + heard") as? String }
        keys.tell()
        var now = try await said()
        XCTAssertEqual(now, "attached 1")
        there = false
        NotificationCenter.default.post(name: .GCKeyboardDidDisconnect, object: nil)
        now = try await said()
        XCTAssertEqual(now, "undefined 2")
    }

    func testAnIPhoneNeverSaysIt() {
        let link = FireLink(pairing: Pairing(host: "192.168.1.98", port: 8851, fingerprint: "fp", token: "tok", deviceID: "dev", name: "Studio"))
        XCTAssertEqual(link.keys != nil, UIDevice.current.userInterfaceIdiom == .pad)
    }
}
