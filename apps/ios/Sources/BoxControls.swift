import UIKit

protocol BoxPainted: UIView { func paint(_ look: BoxLook) }

/// The three ways to speak. One tap chooses; none of them opens the microphone.
final class BoxModes: BoxPlate, BoxPainted {
    private let lit = UIView()
    private var buttons: [UIButton] = []
    private var look = BoxLook()
    var choose: (String) -> Void = { _ in }
    var modes: [BoxWord.State.Mode] = [] { didSet { if modes != oldValue { show(rebuilt: modes.map(\.id) != oldValue.map(\.id)) } } }
    var width: CGFloat { CGFloat(max(modes.count, 1)) * 44 }

    init() {
        super.init(answers: true)
        lit.isUserInteractionEnabled = false
        lit.layer.cornerCurve = .continuous
        contentView.addSubview(lit)
        accessibilityContainerType = .semanticGroup
        accessibilityLabel = "Voice mode"
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    private func show(rebuilt: Bool) {
        if rebuilt {
            buttons.forEach { $0.removeFromSuperview() }
            buttons = modes.map { mode in
                let button = UIButton(type: .custom)
                button.setImage(FireLook.Icon.mode(mode.id).image(FireLook.Size.modeIcon), for: .normal)
                button.accessibilityIdentifier = "box.mode.\(mode.id)"
                button.addAction(UIAction { [weak self] _ in self?.choose(mode.id) }, for: .touchUpInside)
                contentView.addSubview(button)
                return button
            }
        }
        for (mode, button) in zip(modes, buttons) {
            button.isEnabled = mode.on
            button.accessibilityLabel = mode.name
            button.accessibilityTraits = mode.chosen ? [.button, .selected] : .button
            button.accessibilityValue = mode.chosen ? "On" : "Off"
        }
        lit.isHidden = !modes.contains(where: \.chosen)
        paint(look)
        setNeedsLayout()
        guard !rebuilt, !UIAccessibility.isReduceMotionEnabled else { return }
        UIView.animate(withDuration: 0.16) { self.layoutIfNeeded() }
    }

    func paint(_ look: BoxLook) {
        self.look = look
        lit.backgroundColor = look.accent
        for (mode, button) in zip(modes, buttons) {
            button.tintColor = mode.chosen ? look.accentInk : look.ink
            button.alpha = mode.on ? 1 : 0.4
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        for (i, button) in buttons.enumerated() { button.frame = CGRect(x: CGFloat(i) * 44, y: 0, width: 44, height: bounds.height) }
        if let i = modes.firstIndex(where: \.chosen) { lit.frame = CGRect(x: CGFloat(i) * 44, y: 0, width: 44, height: bounds.height).insetBy(dx: 3, dy: 3) }
        lit.layer.cornerRadius = lit.frame.height / 2
    }
}

/// The model and the voice, by name, in Fire's lettering. Their lists are the page's.
final class BoxNames: BoxPlate, BoxPainted {
    /// What goes first where there is little room: how hard the model thinks, the voice's language, the chevrons, the
    /// voice's name for Fire's sign of a voice with the model's short name (as Fire's own narrow row). Where two fingers'
    /// widths don't fit, one button asks which of the two. While a reply is read aloud the room is for "Stop audio": the
    /// model's name is there only if its short form is, whole.
    enum Short: Int, Comparable, CaseIterable {
        case none, effort, code, downs, sign, one
        static func < (a: Short, b: Short) -> Bool { a.rawValue < b.rawValue }
    }

    private let model = UIButton(type: .custom), voice = UIButton(type: .custom)
    /// What a button shows. It is given to the button only when it is another.
    private struct Face: Equatable {
        var line: NSAttributedString, icon: FireLook.Icon?, size: CGFloat = 0, gap: CGFloat = 0, colour: UIColor
        var lead = BoxNames.lead, trail = BoxNames.trail

        /// As wide as the button makes itself for it (BoxTests), worked out without touching the button.
        @MainActor var width: CGFloat {
            let dots = max(1, UITraitCollection.current.displayScale), whole = { (side: CGFloat) in ceil(side * dots) / dots }
            return max(44, ceil(lead + whole(line.size().width) + (icon == nil ? 0 : gap + whole(size)) + trail))
        }
    }

    private static let lead: CGFloat = 9, trail: CGFloat = 8
    /// Beside the voice's sign, which brings its own room, the short name has the least of it: it is whole more often.
    private static let near: CGFloat = 7
    private var look = BoxLook()
    private var said: (model: BoxWord.State.Model?, voice: BoxWord.State.Voice?, quiet: Bool) = (nil, nil, false)
    private var short = Short.none
    private(set) var room: CGFloat = 0
    private var drawn: (model: Face?, voice: Face?) = (nil, nil)
    private(set) var wide: (model: CGFloat, voice: CGFloat) = (0, 0)
    var press: (String) -> Void = { _ in }

    init() {
        super.init(answers: true)
        for view in [model, voice] { contentView.addSubview(view) }
        model.accessibilityIdentifier = "box.model"
        voice.accessibilityIdentifier = "box.voice"
        model.addAction(UIAction { [weak self] _ in self?.press("model") }, for: .touchUpInside)
        voice.addAction(UIAction { [weak self] _ in self.map { $0.press($0.said.quiet ? "quiet" : "voice") } }, for: .touchUpInside)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func set(model: BoxWord.State.Model?, voice: BoxWord.State.Voice?, quiet: Bool) {
        said = (model, voice, quiet)
        show()
    }

    /// Words one after the other, each in its colour, with Fire's gap between them.
    private static func line(_ words: [(String, UIColor)], _ size: CGFloat, track: CGFloat = 0, gap: CGFloat) -> NSAttributedString {
        let line = NSMutableAttributedString()
        for (i, (word, colour)) in words.enumerated() where !word.isEmpty {
            let start = line.length
            line.append(NSAttributedString(string: word, attributes: [.font: UIFont.fire(size), .kern: track, .foregroundColor: colour]))
            if i < words.count - 1, line.length > start { line.addAttribute(.kern, value: track + gap, range: NSRange(location: line.length - 1, length: 1)) }
        }
        return line
    }

    private func modelLine(_ short: Short) -> NSAttributedString {
        let words = [((short >= .sign ? said.model?.short : said.model?.text)?.uppercased() ?? "", look.soft)]
        let more = said.model?.more.uppercased() ?? ""
        return Self.line(short >= .effort || more.isEmpty ? words : words + [(more, look.faint)], FireLook.Letter.label, track: FireLook.Letter.track, gap: FireLook.Letter.labelGap)
    }

    private func voiceLine(_ short: Short) -> NSAttributedString {
        if said.quiet { return Self.line([("Stop audio", look.alert.readable(on: look.fill, ink: look.ink))], FireLook.Letter.caption, gap: 0) }
        guard let voice = said.voice else { return NSAttributedString() }
        let name = [(voice.text, look.soft)]
        return Self.line(short >= .code || voice.code.isEmpty ? name : [(voice.code, look.ink), ("·", look.faint)] + name, FireLook.Letter.caption, gap: FireLook.Letter.captionGap)
    }

    private func modelFace(_ short: Short) -> Face {
        var face = Face(line: modelLine(short), icon: short < .downs ? .down : nil, size: FireLook.Size.modelDown, gap: FireLook.Letter.labelGap, colour: look.soft)
        if short == .sign, !said.quiet, said.voice != nil { (face.lead, face.trail) = (Self.near, 0) }
        return face
    }

    private func voiceFace(_ short: Short) -> Face {
        if short >= .sign, !said.quiet { return Face(line: NSAttributedString(), icon: .voice, size: FireLook.Size.signIcon, colour: look.soft) }
        return Face(line: voiceLine(short), icon: short < .downs && !said.quiet ? .down : nil, size: FireLook.Size.voiceDown, gap: FireLook.Letter.captionGap, colour: look.soft)
    }

    private static func style(_ face: Face) -> UIButton.Configuration {
        var style = UIButton.Configuration.plain()
        style.attributedTitle = AttributedString(face.line)
        style.titleLineBreakMode = .byTruncatingTail
        if let icon = face.icon {
            style.image = icon.image(face.size)
            style.imagePlacement = .trailing
            style.imagePadding = face.gap
        }
        style.baseForegroundColor = face.colour
        style.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: face.lead, bottom: 0, trailing: face.trail)
        return style
    }

    /// The widths of the two in this form; 0 for one that isn't there.
    private func widths(_ short: Short) -> (model: CGFloat, voice: CGFloat) {
        let model = said.model == nil ? 0 : modelFace(short).width
        if said.quiet { return (short == .one ? 0 : model, voiceFace(short).width) }
        return (model, said.voice == nil || (short == .one && said.model != nil) ? 0 : voiceFace(short).width)
    }

    /// As wide as the two are written out, with room to the sides: in a wide pane they take no more.
    var whole: CGFloat {
        let wide = widths(.none)
        return wide.model + wide.voice + 4 * Self.lead
    }

    /// The longest form that fits the room; a name still too long for it ends in dots.
    private func fitting() -> Short {
        Short.allCases.first { next in
            let wide = widths(next)
            return wide.model + wide.voice <= room || (next == .sign && room >= 88 && !said.quiet)
        } ?? .one
    }

    private func show() {
        short = fitting()
        wide = widths(short)
        let faces = (model: modelFace(short), voice: voiceFace(short))
        if faces.model != drawn.model { model.configuration = Self.style(faces.model) }
        if faces.voice != drawn.voice { voice.configuration = Self.style(faces.voice) }
        drawn = (faces.model, faces.voice)
        let one = short == .one && said.model != nil && said.voice != nil && !said.quiet
        if model.showsMenuAsPrimaryAction != one {
            model.showsMenuAsPrimaryAction = one
            model.menu = one ? which : nil
        }
        model.accessibilityLabel = one ? [said.model?.name, said.voice?.name].compactMap { $0 }.joined(separator: ", ") : said.model?.name
        voice.accessibilityLabel = said.quiet ? "Stop audio" : said.voice?.name
        model.isHidden = wide.model == 0
        voice.isHidden = wide.voice == 0
        contentView.isHidden = model.isHidden && voice.isHidden
        setNeedsLayout()
    }

    /// The two by name; each opens its own list.
    private var which: UIMenu {
        UIMenu(children: [UIDeferredMenuElement.uncached { [weak self] done in
            guard let self else { return done([]) }
            let model = UIAction(title: said.model?.text ?? "") { [weak self] _ in self?.press("model") }
            let voice = UIAction(title: said.voice?.text ?? "", image: FireLook.Icon.voice.image(FireLook.Size.menuIcon)) { [weak self] _ in self?.press("voice") }
            done([model, voice])
        }])
    }

    /// The names give way to their other form as the piece takes its new width.
    func fades() {
        let fade = CATransition()
        (fade.type, fade.duration) = (.fade, 0.25)
        contentView.layer.add(fade, forKey: "names")
    }

    /// Never from a layout pass: it changes the buttons.
    func fit(_ room: CGFloat) {
        guard room != self.room else { return }
        self.room = room
        show()
    }

    func paint(_ look: BoxLook) {
        self.look = look
        show()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let (m, v) = wide
        let spare = bounds.width - m - v
        // Room over is shared; too little is taken from the model's name.
        let left = v == 0 ? bounds.width : m == 0 ? 0 : spare >= 0 ? m + spare / 2 : bounds.width - v
        // The piece takes its new width; the names are at once where they belong in it, and fade.
        UIView.performWithoutAnimation {
            model.frame = CGRect(x: 0, y: 0, width: left, height: bounds.height)
            voice.frame = CGRect(x: left, y: 0, width: bounds.width - left, height: bounds.height)
            for view in [model, voice] { view.layoutIfNeeded() }
        }
    }
}

/// Stops the agent's work: Fire's own button, round, with its mark only.
final class BoxStop: UIControl, BoxPainted {
    private let plate = UIView(), mark = UIView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        for view in [plate, mark] { addSubview(view); view.isUserInteractionEnabled = false }
        mark.layer.cornerRadius = FireLook.Stop.markCorner
        plate.layer.borderWidth = 1
        isAccessibilityElement = true
        accessibilityTraits = .button
    }

    required init?(coder: NSCoder) { fatalError("made in code") }
    var standing: CGFloat { isEnabled ? 1 : FireLook.Stop.off }
    override var isEnabled: Bool { didSet { if isEnabled != oldValue, alpha > 0 { alpha = standing } } }
    override var isHighlighted: Bool { didSet { mark.alpha = isHighlighted ? 0.6 : 1 } }

    func paint(_ look: BoxLook) {
        let fill = FireLook.Stop.fill
        plate.backgroundColor = look[FireLook.Stop.under].mixed(fill.part, of: look[.init(fill.token)])
        plate.layer.borderColor = look[FireLook.Stop.edge].cgColor
        mark.backgroundColor = look[FireLook.Stop.ink]
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        // As high as Fire draws it, in a finger's size.
        let spare = (bounds.height - FireLook.Stop.height) / 2
        plate.frame = bounds.insetBy(dx: spare, dy: spare)
        plate.layer.cornerRadius = plate.bounds.height / 2
        let side = FireLook.Stop.mark
        mark.frame = CGRect(x: bounds.midX - side / 2, y: bounds.midY - side / 2, width: side, height: side)
    }
}

/// During a hold, where the finger goes to take it back.
final class BoxStrip: BoxPlate, BoxPainted {
    private let cross = UIImageView(), word = UILabel(), arrow = UIImageView()
    private var look = BoxLook()
    var reached = false { didSet { paint(look) } }

    init() {
        super.init()
        cross.image = FireLook.Icon.cross.image(FireLook.Size.signIcon)
        arrow.image = FireLook.Icon.send.image(FireLook.Size.signIcon)
        word.text = "Slide up here to cancel"
        word.font = .fire(FireLook.Letter.item)
        word.adjustsFontSizeToFitWidth = true
        word.minimumScaleFactor = 0.8
        for view in [cross, word, arrow] { contentView.addSubview(view) }
        for view in [cross, arrow] { view.contentMode = .center }
        isUserInteractionEnabled = false
        accessibilityElementsHidden = true
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func paint(_ look: BoxLook) {
        self.look = look
        contentView.backgroundColor = reached ? look.alert : nil
        let over = look.ground.contrast(look.alert) >= look.ink.contrast(look.alert) ? look.ground : look.ink
        let ink = reached ? over : look.alert.readable(on: look.fill, ink: look.ink)
        word.textColor = ink
        cross.tintColor = ink
        arrow.tintColor = ink
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        contentView.layer.cornerRadius = bounds.height / 2
        cross.frame = CGRect(x: 10, y: 0, width: 24, height: bounds.height)
        arrow.frame = CGRect(x: bounds.width - 34, y: 0, width: 24, height: bounds.height)
        word.frame = CGRect(x: 38, y: 0, width: arrow.frame.minX - 42, height: bounds.height)
    }
}

/// Fire's listening wave: the page says where its line runs, this draws it.
final class BoxWave: UIView, BoxPainted {
    struct Said: Equatable {
        var points: [CGFloat] = [], part: CGFloat = 0
        /// The line's length about its centre as a pause runs out, how faded it is then, and the colour Voice ID gives it.
        var long: CGFloat = 1, shade: CGFloat = 1, ink: UIColor?
    }

    /// Drawn in Fire's own box for it, and pressed flat as a whole, strokes too, as the page does.
    private let drawn = CALayer(), lines = CAShapeLayer(), path = CAShapeLayer(), fading = CAGradientLayer()
    private var ink = UIColor.clear
    var said = Said() { didSet { if said != oldValue, !isHidden { draw() } } }
    override var isHidden: Bool { didSet { if !isHidden { draw() } } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        drawn.bounds = CGRect(x: 0, y: 0, width: FireLook.Wave.width, height: FireLook.Wave.height)
        for line in [lines, path] { (line.fillColor, line.lineWidth, line.frame) = (nil, 1, drawn.bounds) }
        path.strokeColor = UIColor.black.cgColor
        fading.frame = drawn.bounds
        let end = { (x: CGFloat) in CGPoint(x: x / FireLook.Wave.width, y: 0.5) }
        (fading.startPoint, fading.endPoint) = (end(FireLook.Wave.start), end(FireLook.Wave.start + FireLook.Wave.run))
        fading.locations = [0, 0.25, 0.75, 1]
        fading.mask = path
        drawn.addSublayer(lines)
        drawn.addSublayer(fading)
        layer.addSublayer(drawn)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func paint(_ look: BoxLook) {
        lines.strokeColor = look[FireLook.Wave.line].cgColor
        ink = look[FireLook.Wave.ink]
        draw()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        draw()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        for layer in [drawn, lines, path, fading] { layer.contentsScale = max(1, traitCollection.displayScale) }
    }

    private func draw() {
        let middle = FireLook.Wave.height / 2
        let x = { (part: CGFloat) in FireLook.Wave.start + part * FireLook.Wave.run }
        let points = said.points.count < 2 ? [] : said.points.enumerated().map { i, y in
            CGPoint(x: x(CGFloat(i) / CGFloat(said.points.count - 1)), y: y)
        }
        let still = UIAccessibility.isReduceMotionEnabled, rest = CGMutablePath()
        rest.move(to: CGPoint(x: x(0), y: middle))
        rest.addLine(to: CGPoint(x: x(1), y: middle))
        for point in points where !still {
            rest.move(to: point)
            rest.addLine(to: CGPoint(x: point.x, y: middle))
        }
        let ink = said.ink ?? ink, none = ink.withAlphaComponent(0)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        drawn.isHidden = bounds.width == 0
        drawn.position = CGPoint(x: bounds.midX, y: bounds.midY)
        // As wide as Fire draws it, in the middle of its room; narrower only where that is less.
        drawn.setAffineTransform(CGAffineTransform(scaleX: max(0.001, min(1, bounds.width / FireLook.Wave.width) * said.long), y: FireLook.Wave.flat))
        drawn.opacity = Float(said.shade)
        lines.path = rest
        path.path = still ? nil : FirePath.wave(points)
        fading.colors = [none, ink, ink, none].map(\.cgColor)
        CATransaction.commit()
        // How much of it is seen follows a little later, as there.
        CATransaction.begin()
        CATransaction.setAnimationDuration(FireLook.Wave.eases)
        CATransaction.setAnimationTimingFunction(CAMediaTimingFunction(name: .easeInEaseOut))
        fading.opacity = Float(said.part)
        CATransaction.commit()
    }
}

/// Fire's wheel, drawn from Fire's own numbers (FireLook.Wheel): the ring of ticks, the disc, the mode's icon, and how
/// fast the ring goes round in each state.
final class BoxWheel: UIView {
    struct Shows: Equatable { var state = "unsupported", mode = "conversation", slash = false, transcribing = false }

    private(set) var shows = Shows()
    private var look = BoxLook()
    private let ring = CAShapeLayer(), shadow = CALayer(), disc = CAShapeLayer(), light = CAShapeLayer(), slash = CALayer()
    private let icon = UIImageView()
    private var turn = 0.0

    init() {
        super.init(frame: CGRect(x: 0, y: 0, width: FireLook.Wheel.size, height: FireLook.Wheel.size))
        isUserInteractionEnabled = false
        let size = FireLook.Wheel.size, centre = CGPoint(x: size / 2, y: size / 2), face = FireLook.Wheel.face / 2
        let round = { (radius: CGFloat, down: CGFloat) in CGPath(ellipseIn: CGRect(x: centre.x - radius, y: centre.y - radius + down, width: 2 * radius, height: 2 * radius), transform: nil) }
        let ticks = CGMutablePath()
        for i in 0..<Int(360 / FireLook.Wheel.step) {
            let from = (180 + CGFloat(i) * FireLook.Wheel.step) * .pi / 180, to = from + FireLook.Wheel.tick * .pi / 180
            ticks.move(to: CGPoint(x: centre.x + size / 2 * cos(from), y: centre.y + size / 2 * sin(from)))
            ticks.addArc(center: centre, radius: size / 2, startAngle: from, endAngle: to, clockwise: false)
            ticks.addArc(center: centre, radius: FireLook.Wheel.inner, startAngle: to, endAngle: from, clockwise: true)
            ticks.closeSubpath()
        }
        ring.path = ticks
        shadow.shadowPath = round(face, 0)
        shadow.shadowOffset = CGSize(width: 0, height: FireLook.Wheel.shadowDown)
        shadow.shadowRadius = FireLook.Wheel.shadowBlur / 2  // CSS names twice the spread of the blur
        shadow.shadowOpacity = 1
        disc.path = round(face - 0.5, 0)
        disc.lineWidth = 1
        light.path = round(face - 1, 0).subtracting(round(face - 1, 1))
        for part in [ring, shadow, disc, light, slash] {
            part.frame = bounds
            layer.addSublayer(part)
        }
        icon.frame = CGRect(x: centre.x - FireLook.Wheel.icon / 2, y: centre.y - FireLook.Wheel.icon / 2, width: FireLook.Wheel.icon, height: FireLook.Wheel.icon)
        addSubview(icon)
        slash.frame = CGRect(x: centre.x - FireLook.Wheel.slash / 2, y: centre.y - 0.5, width: FireLook.Wheel.slash, height: 1)
        slash.setAffineTransform(CGAffineTransform(rotationAngle: -.pi / 4))
        slash.allowsEdgeAntialiasing = true
        layer.addSublayer(slash)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func show(_ next: Shows, _ look: BoxLook) {
        if next.mode != shows.mode || icon.image == nil { icon.image = FireLook.Icon.mode(next.mode).image(FireLook.Wheel.icon) }
        (shows, self.look) = (next, look)
        let state = FireLook.Wheel.state(next.state)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        ring.fillColor = state.ring.map { look[$0].cgColor }
        ring.isHidden = state.ring == nil
        shadow.shadowColor = look[FireLook.Wheel.shadow].cgColor
        disc.fillColor = look[FireLook.Wheel.ground].cgColor
        disc.strokeColor = look[state.edge].cgColor
        light.fillColor = look[FireLook.Wheel.light].cgColor
        slash.backgroundColor = look[state.ink].cgColor
        slash.isHidden = !next.slash
        CATransaction.commit()
        icon.tintColor = look[state.ink]
        goRound(state.turn > 0 && next.mode == "dictation" && next.transcribing ? FireLook.Wheel.transcribing : state.turn)
    }

    /// The seconds of one round, from where the ring stands now; 0 stands still.
    private func goRound(_ seconds: Double) {
        let next = UIAccessibility.isReduceMotionEnabled || window == nil ? 0 : seconds
        guard next != turn || (next > 0 && ring.animation(forKey: "turn") == nil) else { return }
        turn = next
        let at = next == 0 ? 0 : ring.presentation()?.value(forKeyPath: "transform.rotation.z") as? Double ?? 0
        ring.removeAnimation(forKey: "turn")
        guard next > 0 else { return }
        let round = CABasicAnimation(keyPath: "transform.rotation.z")
        (round.fromValue, round.toValue, round.duration, round.repeatCount) = (at, at + 2 * .pi, next, .infinity)
        round.isRemovedOnCompletion = false  // it still turns when the app comes back to the front
        ring.add(round, forKey: "turn")
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        show(shows, look)
    }
}

/// The wheel under a finger: tapped to talk or dictate, held in push to talk. Let go to send; slid up to the strip, to cancel.
final class BoxOrb: UIControl, BoxPainted {
    enum Said: Equatable { case tap, down, over(Bool), up, cancel }

    var heard: (Said) -> Void = { _ in }
    var shows = BoxWord.State().orb { didSet { if shows != oldValue { show(was: oldValue) } } }
    /// How far past its edge a finger is still on it.
    var reach = UIEdgeInsets.zero
    /// The strip's lower edge, in the orb's own measure.
    var stripBottom: CGFloat = 0
    private(set) var held = false
    private var over = false
    private var look = BoxLook()
    private let wheel = BoxWheel()
    /// Whether the ring is lit: then it needs a ground of its own over the chat.
    var lit: Bool { FireLook.Wheel.state(shows.state).ring != nil || held }
    private let tap = UIImpactFeedbackGenerator(style: .light)

    override init(frame: CGRect) {
        super.init(frame: frame)
        addSubview(wheel)
        isAccessibilityElement = true
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    private var talks: Bool { shows.mode == "push-to-talk" }

    private func show(was: BoxWord.State.Orb) {
        // The page let the hold go itself: the mode changed, the microphone did not open, a call came.
        if held, !talks || (shows.state == "aborted" && was.state != "aborted") { drop() }
        isEnabled = shows.on
        paint(look)
    }

    func paint(_ look: BoxLook) {
        self.look = look
        // Under the finger it is Fire's wheel being pressed at once, before the page has said so.
        let state = held && !["arming", "transmitting"].contains(shows.state) ? "arming" : shows.state
        wheel.show(.init(state: state, mode: shows.mode, slash: shows.slash, transcribing: shows.transcribing), look)
        accessibilityLabel = held ? "Release to send" : shows.name
        accessibilityTraits = .button
        accessibilityHint = talks ? (held ? "Double-tap to send" : "Double-tap to talk, then double-tap to send") : nil
        accessibilityCustomActions = held ? [UIAccessibilityCustomAction(name: "Cancel") { [weak self] _ in self?.finish(.cancel); return true }] : nil
    }

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        CGRect(x: -reach.left, y: -reach.top, width: bounds.width + reach.left + reach.right, height: bounds.height + reach.top + reach.bottom).contains(point)
    }

    // MARK: The finger

    override func beginTracking(_ touch: UITouch, with event: UIEvent?) -> Bool {
        guard shows.on else { return false }
        guard talks else { return true }
        if !held, shows.state != "sending" { start() }
        return held
    }

    override func continueTracking(_ touch: UITouch, with event: UIEvent?) -> Bool {
        if held {
            // On the strip, or over the wheel.
            let finger = touch.location(in: self), now = finger.y <= 0 || (finger.x < 0 && finger.y <= stripBottom)
            if now != over {
                over = now
                if now { tap.impactOccurred() }
                heard(.over(now))
            }
        }
        return true
    }

    override func endTracking(_ touch: UITouch?, with event: UIEvent?) {
        if held { finish(over ? .cancel : .up) } else if !talks, let touch, point(inside: touch.location(in: self), with: event) { heard(.tap) }
    }

    override func cancelTracking(with event: UIEvent?) {
        cancel()
    }

    /// A call, or the app put away: the hold is taken back, as today.
    func cancel() { if held { finish(.cancel) } }

    private func start() {
        held = true
        over = false
        tap.prepare()
        tap.impactOccurred()
        paint(look)
        heard(.down)
    }

    private func finish(_ how: Said) {
        tap.impactOccurred()
        drop(how)
    }

    private func drop(_ how: Said = .cancel) {
        guard held else { return }
        held = false
        over = false
        paint(look)
        heard(how)
    }

    override func accessibilityActivate() -> Bool {
        guard shows.on else { return false }
        if !talks { heard(.tap) } else if held { finish(.up) } else if shows.state != "sending" { start() }
        return true
    }
}
