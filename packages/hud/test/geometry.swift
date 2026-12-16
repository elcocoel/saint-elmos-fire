import Foundation
import CoreGraphics

// Run with the implementation in a single Swift script.
let area = CGRect(x: 0, y: 25, width: 1440, height: 875)
let original = CGRect(x: 410, y: 97, width: 620, height: 320)
func frame(_ saved: [Double]?) -> CGRect {
    HUDGeometry.frame(saved: saved, screens: [area], pointerArea: area)
}
precondition(frame(nil) == original)
precondition(frame([0, 100, 400, 200]) == CGRect(x: 0, y: 100, width: 400, height: 200))
precondition(frame([1400, 100, 400, 200]) == original)
precondition(frame([1399, 100, 400, 200]).minX == 1399)
precondition(frame([0, 860, 400, 200]) == original)
precondition(frame([0, 859, 400, 200]).minY == 859)
precondition(frame([0, 100, 379, 160]) == original)
precondition(frame([0, 100, 380, 159]) == original)
precondition(frame([Double.nan, 0, 400, 200]) == original)
let small = CGRect(x: -800, y: 0, width: 480, height: 240)
precondition(HUDGeometry.frame(saved: nil, screens: [small], pointerArea: small) == small)
print("Native HUD placement and restore checks passed.")

// Snap vectors, in AppKit's upward vertical axis.
let size = CGSize(width: 620, height: 320)
let screen = CGRect(x: -1440, y: 25, width: 1440, height: 875)
func snap(_ x: CGFloat, _ y: CGFloat, _ zoom: CGFloat) -> CGRect {
    HUDGeometry.snappedFrame(cursor: CGPoint(x: x, y: y), size: size, zoom: zoom, area: screen)
}
precondition(snap(-720, 450, 1) == CGRect(x: -1030, y: 178, width: 620, height: 320))
precondition(snap(-720, 450, 0.5).origin == CGPoint(x: -875, y: 154))
precondition(snap(-720, 450, .nan) == snap(-720, 450, 1))
precondition(snap(1000, 2000, 1).origin == CGPoint(x: -40, y: 860))
precondition(snap(-3000, -2000, 1).origin == CGPoint(x: -2020, y: -255))
print("Native snap anchor, zoom, size and 40-point clamps passed.")
