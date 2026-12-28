import WebKit
import XCTest
@testable import Fire

/// The page and the keyboard (Typing.swift): no system bar over it, and on an iPhone the page's height held while the
/// page moves its own message box.
@MainActor
final class TypingTests: XCTestCase {
    private var window: UIWindow!
    private var page: PageView!
    private var box: PageBox!

    override func setUp() async throws {
        page = PageView(frame: .zero, configuration: WKWebViewConfiguration())
        box = PageBox(page: page)
        window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        box.frame = window.bounds
        window.addSubview(box)
        window.layoutIfNeeded()
    }

    private func keyboardShows() {
        NotificationCenter.default.post(name: UIResponder.keyboardWillShowNotification, object: nil, userInfo: [
            UIResponder.keyboardFrameEndUserInfoKey: CGRect(x: 0, y: 544, width: 390, height: 300),
            UIResponder.keyboardAnimationDurationUserInfoKey: 0.1,
        ])
    }

    func testNoBarOverTheKeyboard() {
        XCTAssertNil(page.inputAccessoryView)
    }

    func testThePageFillsItsBoxWithNoKeyboard() {
        XCTAssertEqual(page.frame, box.bounds)
    }

    func testOnlyTheMessageBoxHoldsThePage() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
        keyboardShows()
        XCTAssertFalse(box.moving, "a page that never asked is resized as the keyboard goes")
        box.said("lead")
        keyboardShows()
        XCTAssertTrue(box.moving)
        box.said("still")
        XCTAssertFalse(box.moving)
        box.said("follow")
        keyboardShows()
        XCTAssertFalse(box.moving, "another field was picked")
        box.said("lead")
        box.reset()
        keyboardShows()
        XCTAssertFalse(box.moving, "a page that loads starts over")
    }

    func testThePadsBoxIsInItsPlaceAfterAKeyboardThatLeftWhileItWasOutOfSight() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
        // An iPad's window knows where the keyboard is only on a screen.
        window.windowScene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        window.isHidden = false
        defer { window.isHidden = true }
        let bridge = try XCTUnwrap(box.bridge)
        bridge.heard(["word": "show"])
        bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
        bridge.heard(["word": "place", "foot": 24.0, "typing": 0.0, "left": 0.0, "width": 390.0, "words": 390.0])
        let foot = { () -> CGFloat in
            self.box.layoutIfNeeded()
            return self.page.frame.maxY - bridge.dock.frame.maxY
        }
        XCTAssertEqual(foot(), 24)
        bridge.dock.isHidden = true
        keyboardShows()
        XCTAssertEqual(foot(), 0, "on the keyboard")
        NotificationCenter.default.post(name: UIResponder.keyboardWillHideNotification, object: nil, userInfo: [
            UIResponder.keyboardFrameEndUserInfoKey: CGRect(x: 0, y: 844, width: 390, height: 300),
            UIResponder.keyboardAnimationDurationUserInfoKey: 0.1,
        ])
        XCTAssertEqual(foot(), 24)
    }

    func testAPageThatNeverAnswersIsResizedAllTheSame() async throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
        box.said("lead")
        keyboardShows()
        XCTAssertTrue(box.moving)
        try await Task.sleep(nanoseconds: 1_600_000_000)
        XCTAssertFalse(box.moving)
    }
}
