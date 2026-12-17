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

    func testAPageThatNeverAnswersIsResizedAllTheSame() async throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
        box.said("lead")
        keyboardShows()
        XCTAssertTrue(box.moving)
        try await Task.sleep(nanoseconds: 1_600_000_000)
        XCTAssertFalse(box.moving)
    }
}
