import GameController
import WebKit
import XCTest

@testable import Fire

/// The page hears of a real keyboard as it comes and goes, in the tablet's layout only.
@MainActor
final class KeysTests: XCTestCase {
    func testThePageHearsOfTheKeyboard() async throws {
        let page = WKWebView()
        var there = true
        let keys = Keys(attached: { there })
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

    /// The phone's layout shows no shortcut; a folding phone closed with one said takes it back.
    func testOnlyTheTabletsLayoutSaysIt() async throws {
        let page = WKWebView()
        var tablet = false
        let keys = Keys(attached: { true }, speaks: { tablet })
        keys.page = page
        _ = try await page.evaluateJavaScript("window.heard = 0; addEventListener('fire:real-keyboard', () => heard += 1); true")
        let said = { try await page.evaluateJavaScript("document.documentElement.dataset.realKeyboard + ' ' + heard") as? String }
        for (now, words) in [(false, "undefined 0"), (true, "attached 1"), (false, "undefined 2"), (false, "undefined 2")] {
            tablet = now
            keys.tell()
            let heard = try await said()
            XCTAssertEqual(heard, words)
        }
    }
}
