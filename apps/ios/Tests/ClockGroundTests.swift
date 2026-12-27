import SwiftUI
import XCTest

@testable import Fire

/// The clock and the battery over the splash's print.
@MainActor
final class ClockGroundTests: XCTestCase {
    func testItIsWholeBehindTheBarAndHasNoEdge() {
        for bar in [20, 32, 62] as [CGFloat] {
            let stops = ClockGround.stops(bar: bar), height = ClockGround.height(bar: bar)
            XCTAssertEqual(stops.first?.strength, ClockGround.strength)
            XCTAssertEqual(stops.last?.at ?? 0, 1, accuracy: 0.001)
            XCTAssertEqual(stops.last?.strength ?? 1, 0, accuracy: 0.001)
            XCTAssertGreaterThanOrEqual(stops[1].at * height, bar * 0.7, "the clock stands in the middle of the bar")
            for (a, b) in zip(stops, stops.dropFirst()) {
                XCTAssertGreaterThanOrEqual(b.at, a.at)
                XCTAssertLessThan((a.strength - b.strength) / max((b.at - a.at) * height, 1), 0.03, "a step that shows, \(bar) at \(b.at)")
            }
        }
        XCTAssertEqual(ClockGround.height(bar: 0), 0, "no bar, no ground")
    }

    /// Drawn on black and on white, as the prints are: in the bar's room the ground is near enough its own colour for the
    /// ink that goes with it, whatever room the device's bar takes.
    func testTheInkReadsOnTheWorstOfThePrint() {
        for bar in [20, 24, 32, 47, 59, 62] as [CGFloat] {
            for (ground, ink, print) in [(UIColor(white: 0.98, alpha: 1), UIColor.black, UIColor.black), (UIColor(red: 0.12, green: 0.1, blue: 0.12, alpha: 1), .white, .white)] {
                var (g, p): (CGFloat, CGFloat) = (0, 0), a: CGFloat = 0
                _ = (ground.getWhite(&g, alpha: &a), print.getWhite(&p, alpha: &a))
                let seen = UIColor(white: g * ClockGround.strength + p * (1 - ClockGround.strength), alpha: 1)
                XCTAssertGreaterThanOrEqual(seen.contrast(ink), 4.5)
                XCTAssertGreaterThan(ClockGround.height(bar: bar), bar)
            }
        }
    }
}
