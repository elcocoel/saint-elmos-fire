import SwiftUI

/// The ground under the clock and the battery while the splash's print runs behind them: the launch, the connecting and the
/// pairing screen. It is the splash's own colour, as the Mac's window buttons have on the same prints (index.html,
/// `.lights`), so the ink, which goes with that colour, reads in light and dark.
///
/// Nothing here is per device. iOS says nowhere where the clock or the battery stands in its bar, only how much room the
/// bar takes: the ground is that room, softly ending in the print, and nothing where there is no bar (an iPhone on its side).
struct ClockGround: View {
    let colour: Color
    static let strength = 0.9
    /// How far the bar's room is covered whole, in its own height, and over how many points the ground then goes: as softly
    /// under a small bar as under a tall one.
    static let whole: CGFloat = 0.75, fade: CGFloat = 52

    static func height(bar: CGFloat) -> CGFloat { bar > 0 ? bar * whole + fade : 0 }

    /// Whole behind the bar's line, then easing out: no edge where it begins to go, and none where it is gone.
    static func stops(bar: CGFloat) -> [(at: CGFloat, strength: Double)] {
        let start = bar * whole / max(height(bar: bar), 1)
        return [(0, strength)] + (0...12).map { step in
            let part = Double(step) / 12
            return (start + (1 - start) * part, strength * (1 - part * part * (3 - 2 * part)))
        }
    }

    var body: some View {
        GeometryReader { room in
            let bar = room.safeAreaInsets.top
            LinearGradient(stops: Self.stops(bar: bar).map { .init(color: colour.opacity($0.strength), location: $0.at) }, startPoint: .top, endPoint: .bottom)
                .frame(height: Self.height(bar: bar))
                .frame(maxHeight: .infinity, alignment: .top)
                .ignoresSafeArea()
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
