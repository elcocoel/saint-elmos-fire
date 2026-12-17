import JavaScriptCore
import SwiftUI
import XCTest
@testable import Fire

/// The screen corner radius comes from Resources/screen-corners.json, by the screen's size in points, either way round.
@MainActor
final class ScreenCornerTests: XCTestCase {
    func testListedScreensReadTheirRadius() {
        XCTAssertEqual(ScreenCorner.radius(size: CGSize(width: 402, height: 874)), 62)
        XCTAssertEqual(ScreenCorner.radius(size: CGSize(width: 874, height: 402)), 62)
        XCTAssertEqual(ScreenCorner.radius(size: CGSize(width: 1032, height: 1376)), 30)
        XCTAssertEqual(ScreenCorner.radius(size: CGSize(width: 390, height: 844)), 47.33)
    }

    func testOneSizeWithTwoRadiiTakesTheLarger() {
        XCTAssertEqual(ScreenCorner.radius(size: CGSize(width: 820, height: 1180)), 25)
    }

    func testUnlistedOrSquareScreensSayNothing() {
        XCTAssertNil(ScreenCorner.radius(size: CGSize(width: 375, height: 667)))
        XCTAssertNil(ScreenCorner.radius(size: CGSize(width: 500, height: 500)))
    }
}

/// The status bar's light or dark over the launch picture comes from what the user saved in Fire, never from what the
/// system shows now: that follows the choice itself, and the two once took turns for as long as the picture stood.
@MainActor
final class LaunchSchemeTests: XCTestCase {
    private func kept(_ mode: String?) -> String {
        let values = ["constellation.appearance.themeId": "pitch", "constellation.appearance.mode": mode].compactMapValues { $0 }
        return String(decoding: try! JSONEncoder().encode(["values": values]), as: UTF8.self)
    }

    func testOnlyASavedLightOrDarkIsAChoice() {
        XCTAssertEqual(LaunchTheme.scheme(in: kept("light")), .light)
        XCTAssertEqual(LaunchTheme.scheme(in: kept("dark")), .dark)
        for none in [kept("system"), kept(nil), "", "{", "[]", #"{"values":[]}"#, #"{"values":{"constellation.appearance.mode":1}}"#] {
            XCTAssertNil(LaunchTheme.scheme(in: none), none)
        }
    }

    /// The picture's colours come from launch.js: a choice is what it draws, whatever the system shows; without one it
    /// draws what the system shows.
    func testItIsWhatThePictureDraws() throws {
        let file = try XCTUnwrap(Bundle.main.url(forResource: "launch", withExtension: "js", subdirectory: "fire-splash"))
        let page = try XCTUnwrap(JSContext())
        page.evaluateScript(try String(contentsOf: file, encoding: .utf8))
        for saved in [kept("light"), kept("dark"), kept("system"), kept(nil), "", "{"] {
            for dark in [true, false] {
                let drawn = page.objectForKeyedSubscript("fireLaunch").call(withArguments: [saved, "", "", dark])?.forProperty("mode").toString()
                let scheme = LaunchTheme.scheme(in: saved) ?? (dark ? .dark : .light)
                XCTAssertEqual(drawn, scheme == .dark ? "dark" : "light", "\(saved) \(dark)")
            }
        }
    }
}
