import UIKit

/// The page's own colours, by their tokens' names, said by it (native-box/dock-state.ts, LOOK).
struct BoxLook: Equatable {
    private var colours: [String: UIColor] = [
        "background": .systemBackground, "surface-card": .systemBackground, "surface-muted": .secondarySystemBackground, "surface-overlay": .separator,
        "border": .separator, "border-subtle": .separator, "text-primary": .label, "text-secondary": .secondaryLabel,
        "text-tertiary": .secondaryLabel, "accent": .label, "accent-subtle": .secondarySystemFill,
        "accent-foreground": .systemBackground, "status-error": .systemRed, "status-warning": .systemOrange,
    ]
    var dark = false

    init() {}

    @MainActor
    init?(body: [String: Any]) {
        for name in colours.keys {
            guard let colour = (body[name] as? String).flatMap({ PadEdges.color($0) }) else { return nil }
            colours[name] = colour
        }
        dark = body["dark"] as? Bool ?? false
    }

    subscript(_ ink: FireLook.Ink) -> UIColor {
        let colour = colours[ink.token] ?? .label
        return ink.part == 1 ? colour : colour.withAlphaComponent(colour.cgColor.alpha * ink.part)
    }
    var names: Set<String> { Set(colours.keys) }
    /// The ground of the chat in front (orca-theme.css, "the active pane").
    var chat: UIColor { self[.init("background")].mixed(FireLook.Ground.tint, of: ink) }
    var ground: UIColor { self[.init("surface-card")] }
    var fill: UIColor { self[.init("surface-muted")] }
    var line: UIColor { self[.init("border-subtle")] }
    var ink: UIColor { self[.init("text-primary")] }
    var soft: UIColor { self[.init("text-secondary")] }
    var faint: UIColor { self[.init("text-tertiary")] }
    var accent: UIColor { self[.init("accent")] }
    var accentInk: UIColor { self[.init("accent-foreground")] }
    var alert: UIColor { self[.init("status-error")] }
    /// The accent as the caret, where it must be seen.
    var lit: UIColor { accent.readable(on: fill, least: 3, ink: ink) }
}

extension UIColor {
    /// This colour with some of another in it, as the page's color-mix.
    func mixed(_ part: CGFloat, of other: UIColor) -> UIColor {
        var (r, g, b, a, r2, g2, b2, a2) = (CGFloat(0), CGFloat(0), CGFloat(0), CGFloat(0), CGFloat(0), CGFloat(0), CGFloat(0), CGFloat(0))
        getRed(&r, green: &g, blue: &b, alpha: &a)
        other.getRed(&r2, green: &g2, blue: &b2, alpha: &a2)
        return UIColor(red: r + (r2 - r) * part, green: g + (g2 - g) * part, blue: b + (b2 - b) * part, alpha: a + (a2 - a) * part)
    }

    private var light: CGFloat {
        var (r, g, b, a) = (CGFloat(0), CGFloat(0), CGFloat(0), CGFloat(0))
        getRed(&r, green: &g, blue: &b, alpha: &a)
        func linear(_ x: CGFloat) -> CGFloat { x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4) }
        return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
    }

    /// The contrast between two colours, as the page's themes are checked (packages/tokens: at least 4.5 for text).
    func contrast(_ other: UIColor) -> CGFloat {
        let (a, b) = (light, other.light)
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }

    /// This colour where it can be read on that ground: as it is, or as little of the theme's own ink in it as it takes.
    func readable(on ground: UIColor, least: CGFloat = 4.5, ink: UIColor) -> UIColor {
        var now = self
        for part in stride(from: CGFloat(0.1), through: 1, by: 0.1) where now.contrast(ground) < least { now = mixed(part, of: ink) }
        return now
    }
}

/// What a piece of the box stands on: Apple's glass from iOS 26, its blur material before it. Content goes in
/// `contentView`. Light, dark, contrast and Reduce Transparency are the system's.
class BoxPlate: UIVisualEffectView {
    private var corner: CGFloat = 0
    private var answers = false

    static var glass: Bool {
        #if targetEnvironment(simulator)
            // Proof runs: the look of iOS 17 to 25 on a newer Simulator.
            if ProcessInfo.processInfo.arguments.contains("-solid") { return false }
        #endif
        if #available(iOS 26.0, *) { return true }
        return false
    }

    /// Neighbouring pieces of glass are one to the system; before iOS 26 the pieces simply stand side by side.
    static func group() -> UIVisualEffectView { UIVisualEffectView(effect: together()) }

    static func together() -> UIVisualEffect? {
        if #available(iOS 26.0, *), glass {
            let group = UIGlassContainerEffect()
            group.spacing = 6  // less than the room between the pieces at rest: they merge only as one comes out of another
            return group
        }
        return nil
    }

    /// `answers`: it moves under a finger, as the system's own buttons of glass do. `corner`: at most this round.
    init(answers: Bool = false, corner: CGFloat = 22) {
        (self.corner, self.answers) = (corner, answers)
        if #available(iOS 26.0, *), Self.glass {
            super.init(effect: Self.piece(answers))
            cornerConfiguration = .capsule(maximumRadius: Double(corner))
        } else {
            super.init(effect: UIBlurEffect(style: .systemMaterial))
            clipsToBounds = true
            layer.cornerCurve = .continuous
        }
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    @available(iOS 26.0, *)
    private static func piece(_ answers: Bool) -> UIGlassEffect {
        let glass = UIGlassEffect(style: .regular)
        glass.isInteractive = answers
        return glass
    }

    /// There, or gone, as the system's glass comes and goes when this is asked within a movement.
    func stands(_ on: Bool) {
        away = !on
        if #available(iOS 26.0, *), Self.glass { effect = on ? Self.piece(answers) : nil } else { alpha = on ? 1 : 0 }
    }
    private var away = false

    /// Light or dark as Fire is, not as the phone is. Glass that is on the screen can keep the look it had, so it is
    /// given anew.
    func turn(_ style: UIUserInterfaceStyle) {
        guard overrideUserInterfaceStyle != style else { return }
        overrideUserInterfaceStyle = style
        if #available(iOS 26.0, *), Self.glass {
            effect = nil
            if !away { effect = Self.piece(answers) }
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if !Self.glass { layer.cornerRadius = min(corner, bounds.height / 2) }
    }
}

extension FireLook.Icon {
    /// How a mode is drawn, on its button and on the wheel.
    static func mode(_ id: String) -> FireLook.Icon {
        switch id {
        case "push-to-talk": .hold
        case "dictation": .dictate
        default: .mic
        }
    }

    /// Fire's drawing at this size, in the colour of where it stands.
    func image(_ size: CGFloat) -> UIImage {
        let path = FirePath.read(self.path)
        return UIGraphicsImageRenderer(size: CGSize(width: size, height: size)).image { drawing in
            drawing.cgContext.scaleBy(x: size / 256, y: size / 256)
            drawing.cgContext.addPath(path)
            drawing.cgContext.fillPath()
        }.withRenderingMode(.alwaysTemplate)
    }
}

enum FirePath {
    /// Reads what fire-look.mjs writes: M, L, C and Z, each with its numbers.
    static func read(_ text: String) -> CGPath {
        let path = CGMutablePath()
        var parts = text.split(separator: " ").makeIterator()
        func point() -> CGPoint { CGPoint(x: parts.next().flatMap { Double($0) } ?? 0, y: parts.next().flatMap { Double($0) } ?? 0) }
        while let part = parts.next() {
            switch part {
            case "M": path.move(to: point())
            case "L": path.addLine(to: point())
            case "C":
                let (one, two) = (point(), point())
                path.addCurve(to: point(), control1: one, control2: two)
            default: path.closeSubpath()
            }
        }
        return path
    }

    /// The wave's line through its points, rounded as the page rounds it (VoiceSignalIndicator.tsx, buildVoiceFlowPath).
    static func wave(_ points: [CGPoint]) -> CGPath {
        let path = CGMutablePath()
        guard let first = points.first else { return path }
        path.move(to: first)
        for i in 0..<(points.count - 1) {
            let (before, at, next, after) = (points[max(0, i - 1)], points[i], points[i + 1], points[min(points.count - 1, i + 2)])
            path.addCurve(to: next, control1: CGPoint(x: at.x + (next.x - before.x) / 6, y: at.y + (next.y - before.y) / 6),
                          control2: CGPoint(x: next.x - (after.x - at.x) / 6, y: next.y - (after.y - at.y) / 6))
        }
        return path
    }
}

extension UIFont {
    /// Fire's own letter, the page's file. It holds one weight, so what the page calls heavier is drawn the same there too.
    static func fire(_ size: CGFloat) -> UIFont { UIFont(name: "DMSans-Regular", size: size) ?? .systemFont(ofSize: size) }
}

/// The chat goes on under the box and fades there, into its own ground: no letters behind a label, and still no bar.
/// It begins at the box's own top, so what the page has just over the box (the workers' chip) stays whole.
final class BoxFade: UIView {
    /// How much of the ground lies over the chat under the box.
    private static let most: CGFloat = 0.98
    /// This long and even, it is done where the box's lower row begins. The page's working light ends there too
    /// (WorkingLight.tsx, APP_FADE).
    private static let long: CGFloat = 60
    /// A short one over the box, for when what stands there has a ground of its own.
    static let over: CGFloat = 8
    var colour = UIColor.clear { didSet { paint() } }
    /// What the page has over the box stands on the chat's ground already: here it goes on from there.
    var low = false { didSet { if low != oldValue { paint() } } }
    override class var layerClass: AnyClass { CAGradientLayer.self }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    override func layoutSubviews() {
        super.layoutSubviews()
        paint()
    }

    /// How much of the ground there is this far down the box.
    func ground(_ down: CGFloat) -> CGFloat {
        let part = low ? (down + Self.over) / Self.over : down / Self.long, way = min(1, max(0, part))
        return way * way * (3 - 2 * way) * Self.most
    }

    private func paint() {
        guard let layer = layer as? CAGradientLayer, bounds.height > 0 else { return }
        let steps = (0...12).map { low ? CGFloat($0) / 12 * Self.over - Self.over : CGFloat($0) / 12 * Self.long }
        layer.colors = steps.map { colour.withAlphaComponent(ground($0)).cgColor }
        layer.locations = steps.map { NSNumber(value: Double(($0 + Self.over) / bounds.height)) }
    }
}
