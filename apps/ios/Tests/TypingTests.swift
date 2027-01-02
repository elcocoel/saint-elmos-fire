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
    /// The device's own kind of window: the room decides the layout, not the device.
    private let size = UIDevice.current.userInterfaceIdiom == .pad ? CGSize(width: 834, height: 1210) : CGSize(width: 390, height: 844)

    override func setUp() async throws {
        page = PageView(frame: .zero, configuration: WKWebViewConfiguration())
        box = PageBox(page: page, room: Room(width: size.width, height: size.height)) // an open folding phone's own screen has the tablet's
        window = UIWindow(frame: CGRect(origin: .zero, size: size))
        box.frame = window.bounds
        window.addSubview(box)
        window.layoutIfNeeded()
    }

    private func keyboardShows() {
        NotificationCenter.default.post(name: UIResponder.keyboardWillShowNotification, object: nil, userInfo: [
            UIResponder.keyboardFrameEndUserInfoKey: CGRect(x: 0, y: size.height - 300, width: size.width, height: 300),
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
        window.frame = CGRect(origin: .zero, size: size)
        window.isHidden = false
        defer { window.isHidden = true }
        let bridge = try XCTUnwrap(box.bridge)
        bridge.heard(["word": "show"])
        bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
        bridge.heard(["word": "place", "foot": 24.0, "typing": 0.0, "left": 0.0, "width": Double(size.width), "words": 390.0])
        let foot = { () -> CGFloat in
            self.box.layoutIfNeeded()
            return self.page.frame.maxY - bridge.dock.frame.maxY
        }
        XCTAssertEqual(foot(), 24)
        bridge.dock.isHidden = true
        keyboardShows()
        XCTAssertEqual(foot(), 0, "on the keyboard")
        NotificationCenter.default.post(name: UIResponder.keyboardWillHideNotification, object: nil, userInfo: [
            UIResponder.keyboardFrameEndUserInfoKey: CGRect(x: 0, y: size.height, width: size.width, height: 300),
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
