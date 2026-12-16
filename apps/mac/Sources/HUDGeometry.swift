import Foundation
import CoreGraphics

enum HUDGeometry {
    /// The grab anchor is half the window width and 48 CSS pixels below its top.
    /// Work in top-left coordinates, then convert the clamped origin back to AppKit.
    static func snappedFrame(cursor: CGPoint, size: CGSize, zoom: CGFloat, area: CGRect) -> CGRect {
        let scale = zoom.isFinite && zoom > 0 ? zoom : 1
        let x = floor(cursor.x - floor(size.width / 2 + 0.5) * scale + 0.5)
        let top = floor(area.maxY - cursor.y - 48 * scale + 0.5)
        let clampedX = min(max(x, area.minX + 40 - size.width), area.maxX - 40)
        let clampedTop = min(max(top, 40 - size.height), area.height - 40)
        return CGRect(origin: CGPoint(x: clampedX, y: area.maxY - clampedTop - size.height), size: size)
    }

    // AppKit coordinates increase upward. Translate the top-left work-area
    // calculation into a gap above the bottom of the pointer display.
    static func frame(saved: [Double]?, screens: [CGRect], pointerArea: CGRect?) -> CGRect {
        if let saved, saved.count == 4, saved.allSatisfy(\.isFinite), saved[2] >= 380, saved[3] >= 160 {
            let frame = CGRect(x: saved[0], y: saved[1], width: saved[2], height: saved[3])
            if screens.contains(where: { area in
                frame.minX < area.maxX - 40 && frame.maxX > area.minX + 40 &&
                frame.minY < area.maxY - 40 && frame.maxY > area.minY + 40
            }) { return frame }
        }
        guard let area = pointerArea else { return CGRect(x: 0, y: 0, width: 620, height: 320) }
        let width = min(620, area.width), height = min(320, area.height)
        return CGRect(x: round(area.midX - width / 2), y: round(min(area.maxY - height, area.minY + 72)),
                      width: width, height: height)
    }
}
