import XCTest

/// Fire by finger, on a Simulator with no hardware keyboard (scripts/finger.sh detaches it): what a mouse, a browser's
/// touch emulation or a Simulator with its keyboard attached can't show. The app is paired and shows a chat.
final class FingerTests: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "com.dearsaintelmo.fire.phone")
    var keyboard: Bool { app.keyboards.firstMatch.waitForExistence(timeout: 3) }
    /// The open chat's tab: a web view's tab reads as a button that says everything in it. Its name is in the first half.
    /// A tab under an open side panel is there too: the first one a finger reaches.
    var tab: XCUIElement {
        let tabs = app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS 'Hide tab'"))
        return tabs.allElementsBoundByIndex.first { $0.isHittable } ?? tabs.firstMatch
    }
    var title: XCUICoordinate { tab.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.5)) }
    func said(_ words: String) -> XCUIElement { app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", words)).firstMatch }

    /// iOS's own bar over a selection.
    var selecting: Bool { app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Translate'")).firstMatch.exists }

    override func setUpWithError() throws {
        continueAfterFailure = false
        app.launchArguments = ["-silent"]
        app.launch() // each from the start: no keyboard, menu or field left by the one before
        XCTAssertTrue(tab.waitForExistence(timeout: 30), "no chat on screen: pair the app and open one")
        sleep(3) // the page draws its chats anew once the computer answers
        XCTAssertTrue(tab.waitForExistence(timeout: 30))
        XCTAssertTrue(app.webViews.textViews.firstMatch.waitForExistence(timeout: 10))
    }

    /// The check itself: with a hardware keyboard attached no field ever brings one, and the rest would prove nothing.
    func test1TheMessageBoxBringsTheKeyboard() {
        app.webViews.textViews.firstMatch.tap()
        XCTAssertTrue(keyboard, "the Simulator still has its hardware keyboard")
    }

    func test2TheNameOpensWithTheKeyboard() {
        title.doubleTap()
        XCTAssertTrue(keyboard, "the name's field opened after the touch was over")
        app.keyboards.buttons["Return"].firstMatch.tap()
    }

    func test3AHeldFingerOpensTheMenuAndSelectsNothing() {
        title.press(forDuration: 1)
        XCTAssertTrue(said("Change title").waitForExistence(timeout: 3), "no menu under a held finger")
        XCTAssertFalse(selecting, "iOS selected the name")
        // Naming it from the menu brings the keyboard too.
        said("Change title").tap()
        XCTAssertTrue(keyboard, "the menu's name field came after the touch")
        app.keyboards.buttons["Return"].firstMatch.tap()
    }

    /// Moving on: an iPad's tab leaves its menu and is dragged. An iPhone shows one chat, so there is nothing to drag and
    /// the menu stays. On neither does iOS select the page.
    func test4HoldingAndMovingOn() {
        // Half a point: a finger is between whole points nearly always, and iOS then gives the window the focus mid-hold.
        let point = title.screenPoint, start = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: point.x, dy: point.y.rounded(.down) + 0.5))
        start.press(forDuration: 1, thenDragTo: start.withOffset(CGVector(dx: 40, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.3)
        sleep(1)
        XCTAssertFalse(selecting, "iOS selected the page under the menu")
        if UIDevice.current.userInterfaceIdiom == .pad { XCTAssertFalse(said("Change title").exists, "the menu stayed over the drag") }
    }

    /// The strip past its last tab holds no text; iOS took the page's.
    func test5HoldingTheEmptyStripSelectsNothing() {
        let plus = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == 'New tab'")).allElementsBoundByIndex.first { $0.isHittable }
        guard let plus else { return XCTAssertEqual(UIDevice.current.userInterfaceIdiom, .phone, "no + after the tabs") }
        plus.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5)).withOffset(CGVector(dx: 14, dy: 0)).press(forDuration: 1.2)
        XCTAssertFalse(selecting, "iOS selected the page")
    }
}
