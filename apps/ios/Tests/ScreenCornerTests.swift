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
