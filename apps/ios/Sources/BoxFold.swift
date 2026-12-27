import UIKit

/// Several choices under one circle: it shows the chosen one's icon. A tap or a hold opens them all in the system's own
/// menu over it, the chosen one ticked; a finger that holds can slide to one and let go. Nothing here opens the microphone.
final class BoxFold: BoxPlate, BoxPainted {
    struct Choice: Equatable { var id: String, name: String, icon: FireLook.Icon?, chosen: Bool, on: Bool, ink: FireLook.Ink? = nil }
    /// What the circle itself shows. `lit`: on the accent's round, as Fire marks the chosen mode.
    struct Face: Equatable { var icon: FireLook.Icon, ink = FireLook.Ink("text-primary"), lit = false, name = "", value = "" }

    private let round = UIView(), button = UIButton(type: .custom)
    private var look = BoxLook()
    /// The accent's round in it, which stands as far from the glass's edge all the way round.
    private static let inner: CGFloat = 30
    private(set) var choices: [Choice] = []
    private(set) var face: Face
    var choose: (String) -> Void = { _ in }
    var opens: () -> Void = {}

    init(id: String, face: Face) {
        self.face = face
        super.init(answers: true)
        round.isUserInteractionEnabled = false
        round.layer.cornerRadius = Self.inner / 2
        for view in [round, button] { contentView.addSubview(view) }
        button.accessibilityIdentifier = id
        button.showsMenuAsPrimaryAction = true
        button.preferredMenuElementOrder = .fixed
        button.menu = UIMenu(options: .singleSelection, children: [UIDeferredMenuElement.uncached { [weak self] done in
            self?.opens()
            done(self?.rows ?? [])
        }])
        show()
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func set(_ face: Face, _ choices: [Choice]) {
        guard face != self.face || choices != self.choices else { return }
        (self.face, self.choices) = (face, choices)
        show()
    }

    var rows: [UIMenuElement] {
        choices.map { one in
            var icon = one.icon?.image(FireLook.Size.menuIcon)
            if let ink = one.ink { icon = icon?.withTintColor(look[ink], renderingMode: .alwaysOriginal) }
            return UIAction(title: one.name, image: icon, attributes: one.on ? [] : .disabled, state: one.chosen ? .on : .off) { [weak self] _ in
                if !one.chosen { self?.choose(one.id) }
            }
        }
    }

    private func show() {
        button.setImage(face.icon.image(FireLook.Size.modeIcon), for: .normal)
        button.isEnabled = choices.contains(where: \.on)  // it stays where it is, greyed, when there is nothing to choose
        button.accessibilityLabel = face.name
        button.accessibilityValue = face.value
        round.isHidden = !face.lit
        paint(look)
    }

    func paint(_ look: BoxLook) {
        self.look = look
        round.backgroundColor = look.accent
        button.tintColor = face.lit ? look.accentInk : look[face.ink].readable(on: look.fill, ink: look.ink)
        contentView.alpha = button.isEnabled ? 1 : 0.4
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        button.frame = contentView.bounds
        round.frame = CGRect(x: (bounds.width - Self.inner) / 2, y: (bounds.height - Self.inner) / 2, width: Self.inner, height: Self.inner)
    }
}

extension FireLook.Icon {
    /// A permission's own icon; the settings' for one that is none of Fire's four.
    static func permission(_ mode: String) -> FireLook.Icon {
        switch mode {
        case "ask": .ask
        case "accept-edits": .edits
        case "auto": .auto
        case "full-access": .full
        default: .settings
        }
    }
}

/// How much of the chat's context is used: Fire's own meter, as its folded message box has it, in the same place, the
/// middle of the room under the words. It is there with nothing in it too. Only to be read: a tap there is on the words.
final class BoxMeter: UIView, BoxPainted {
    private let fill = UIView()
    private var look = BoxLook()
    var said: BoxWord.State.Context? { didSet { if said != oldValue { paint(look); setNeedsLayout() } } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        clipsToBounds = true
        addSubview(fill)
        accessibilityIdentifier = "box.context"
        for view in [self, fill] { view.layer.cornerRadius = FireLook.Meter.height / 2 }
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func paint(_ look: BoxLook) {
        self.look = look
        backgroundColor = look[FireLook.Meter.track]
        fill.backgroundColor = look[said?.critical == true ? FireLook.Meter.critical : FireLook.Meter.fill]
        isAccessibilityElement = said != nil
        accessibilityLabel = said?.name
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        fill.frame = CGRect(x: 0, y: 0, width: bounds.width * min(1, max(0, said?.part ?? 0)), height: bounds.height)
    }
}
