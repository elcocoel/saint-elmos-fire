import UIKit

/// The message box and the voice controls, over the page's place for them.
@MainActor
final class BoxDock: UIView, UITextViewDelegate {
    private enum Size {
        static let side: CGFloat = 12, gap: CGFloat = 8
        /// A finger's size: every button is at least this.
        static let round: CGFloat = 44
        static let orb = FireLook.Wheel.size, send = FireLook.Send.size
        /// The clear space round the wheel's ring, which is there when the ring isn't lit too.
        static let clear: CGFloat = 12
        static let column = orb + 2 * clear
        static let wave: CGFloat = 96, leastWave: CGFloat = 28
        static let lines: CGFloat = 6
    }

    weak var bridge: BoxBridge?
    var state = BoxWord.State() { didSet { if state != oldValue { showState() } } }
    var look = BoxLook() { didSet { if look != oldValue { paint() } } }
    var heard = BoxWave.Said() { didSet { wave.said = heard } }
    var covered = false { didSet { if covered != oldValue { fade() } } }
    /// Something of the page's (a list, a notice) stands just over the box: nothing of the box lies on it.
    var near = false { didSet { if near != oldValue { ground.low = near } } }
    var takes = false
    private var shown = false
    private var waiting: [() -> Void] = []
    private var quiet: DispatchWorkItem?
    private var writing = false
    private var turned: Bool?

    private let modes = BoxModes()
    private let names = BoxNames()
    private let stop = BoxStop()
    private let strip = BoxStrip()
    private let group = BoxPlate.group()
    private let ground = BoxFade()
    private let plus = UIButton(type: .system)
    private let plusPlate = BoxPlate(answers: true)
    private let box = BoxPlate()
    private let orbPlate = BoxPlate(corner: FireLook.Wheel.size / 2)
    private let field = BoxField()
    private let hint = UILabel()
    private let wave = BoxWave()
    private let send = UIButton(type: .custom)
    private let orb = BoxOrb()
    private lazy var pickers = BoxPickers(dock: self)

    init() {
        super.init(frame: .zero)
        isHidden = true
        clipsToBounds = false
        tall.isActive = true
        addSubview(ground)
        addSubview(group)
        for view in [modes, names, strip, plusPlate, box, orbPlate] { group.contentView.addSubview(view) }
        plusPlate.contentView.addSubview(plus)
        for view in [field, hint, wave, send] { box.contentView.addSubview(view) }
        for view in [stop, orb] { addSubview(view) }
        modes.choose = { [weak self] in self?.bridge?.mode($0) }
        names.press = { [weak self] in self?.bridge?.press($0) }
        stop.addAction(UIAction { [weak self] _ in self?.bridge?.press("stop") }, for: .touchUpInside)
        send.addAction(UIAction { [weak self] _ in self?.bridge?.send() }, for: .touchUpInside)
        strip.isHidden = true
        field.delegate = self
        field.onPaste = { [weak self] in self?.bridge?.paste($0) }
        field.onFiles = { [weak self] in self?.pickers.paste($0, $1) }
        field.chat = { [weak self] in self?.bridge?.chat }
        hint.isAccessibilityElement = false
        hint.adjustsFontForContentSizeCategory = true
        (hint.adjustsFontSizeToFitWidth, hint.minimumScaleFactor) = (true, 0.75)
        plus.showsMenuAsPrimaryAction = true
        plus.menu = pickers.menu
        plus.accessibilityLabel = "Attach file"
        plus.accessibilityIdentifier = "box.plus"
        plus.setImage(FireLook.Icon.plus.image(FireLook.Size.plusIcon), for: .normal)
        send.setImage(FireLook.Icon.send.image(FireLook.Size.sendIcon), for: .normal)
        send.setImage(send.image(for: .normal), for: .disabled)  // as Fire draws it, not dimmed by the system
        send.layer.borderWidth = 1
        send.layer.cornerRadius = Size.send / 2
        send.accessibilityIdentifier = "box.send"
        orb.accessibilityIdentifier = "box.orb"
        stop.accessibilityIdentifier = "box.stop"
        field.accessibilityIdentifier = "box.field"
        orb.heard = { [weak self] in self?.orbSaid($0) }
        // The same sizes as the page's, for a person who asks for larger words: the controls keep their room.
        maximumContentSizeCategory = .accessibilityMedium
        fonts()
        showState()
        paint()
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (dock: BoxDock, _: UITraitCollection) in
            dock.fonts()
            dock.grow()
        }
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    // MARK: The words

    var text: String { field.text ?? "" }
    var caret: NSRange { field.selectedRange }

    /// The page's words for a chat, whole.
    func write(_ text: String, caret: NSRange?, takes: Bool) {
        waiting = []
        writing = true
        if field.text != text { field.text = text }
        let length = text.utf16.count
        field.selectedRange = caret.map { NSRange(location: min($0.location, length), length: min($0.length, length - min($0.location, length))) }
            ?? NSRange(location: length, length: 0)
        writing = false
        field.undoManager?.removeAllActions()
        self.takes = takes
        wordsChanged()
    }

    /// A change the page made, where it made it: the rest of the field, its caret and the keyboard's own state stay.
    func change(_ change: TextChange, to text: String, caret: NSRange?) {
        writing = true
        let was = field.selectedRange
        field.inputDelegate?.textWillChange(field)
        field.textStorage.beginEditing()
        var at = 0
        for step in change.steps {
            switch step {
            case let .keep(some): at += some
            case let .drop(some): field.textStorage.deleteCharacters(in: NSRange(location: at, length: some))
            case let .put(words):
                field.textStorage.insert(NSAttributedString(string: words, attributes: field.typingAttributes), at: at)
                at += words.utf16.count
            }
        }
        field.textStorage.endEditing()
        field.inputDelegate?.textDidChange(field)
        if field.text != text { field.text = text }
        let start = change.moved(was.location, pushed: true), end = change.moved(was.location + was.length, pushed: true)
        let next = caret ?? NSRange(location: start, length: max(0, end - start))
        if next.location + next.length <= text.utf16.count { field.selectedRange = next }
        writing = false
        field.undoManager?.removeAllActions()
        wordsChanged()
        if caret != nil { field.scrollRangeToVisible(field.selectedRange) }
    }

    /// The page's news waits for the keyboard: while a word is being composed (Japanese, Chinese, Korean) the field is
    /// the keyboard's, and a change made between two quick keys makes it drop the keys it still has to deliver.
    func whenFree(_ work: @escaping () -> Void) {
        waiting.append(work)
        if field.isFirstResponder { freeSoon() } else { free() }
    }

    private func freeSoon() {
        quiet?.cancel()
        let next = DispatchWorkItem { [weak self] in self?.free() }
        quiet = next
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.04, execute: next)
    }

    /// Ends what is being composed, and tells it.
    func settle() {
        if field.markedTextRange != nil { field.unmarkText() }
        free()
    }

    private func free() {
        guard field.markedTextRange == nil else { return }
        quiet?.cancel()
        bridge?.changed()
        let news = waiting
        waiting = []
        news.forEach { $0() }
    }

    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        guard takes else { return false }
        if text == "\n", textView.markedTextRange == nil {
            bridge?.enter()  // the page's: it picks from an open list, or sends, as Return does in today's box
            return false
        }
        return true
    }

    func textViewDidChange(_ textView: UITextView) {
        guard !writing else { return }
        wordsChanged()
        if textView.markedTextRange == nil { bridge?.changed() }
        if !waiting.isEmpty { freeSoon() }
    }

    func textViewDidChangeSelection(_ textView: UITextView) {
        if !writing, textView.markedTextRange == nil { bridge?.caretMoved() }
    }

    func textViewDidBeginEditing(_ textView: UITextView) { bridge?.typing(true) }
    func textViewDidEndEditing(_ textView: UITextView) {
        settle()
        bridge?.typing(false)
    }

    func letGo() { field.resignFirstResponder() }

    private func wordsChanged() {
        showWords()
        grow()
    }

    /// As high as the words ask, and the page is told. All that depends on the room is chosen here: a pass of layout only
    /// places the pieces. One that changed a button or the field could ask for the next pass, and that one for another.
    private func grow() {
        let width = superview?.bounds.width ?? bounds.width
        boxHigh = boxHeight(width)
        let long = wordsHeight(width) > boxHigh + 1
        if field.isScrollEnabled != long { field.isScrollEnabled = long }
        names.fit(namesRoom(width).width)
        let now = wantedHeight(width: width)
        setNeedsLayout()
        if tall.constant != now { tall.constant = now }
        superview?.layoutIfNeeded()
        bridge?.height(now)
    }

    private var boxHigh = Size.round
    /// Never higher than it asks for, whatever lays it out.
    private lazy var tall = heightAnchor.constraint(equalToConstant: 0)

    // MARK: Coming and going

    func show(_ on: Bool) {
        shown = on
        if !on { orb.cancel() }
        if on { grow() }
        fade()
    }

    private func fade() {
        let on = shown && !covered
        if on { isHidden = false }
        bridge?.trial.box(on)
        // It stands in for the page's own box, so it is there at once; under a page's sheet it fades with it.
        UIView.animate(withDuration: shown ? 0.16 : 0, delay: 0, options: .beginFromCurrentState) { self.alpha = on ? 1 : 0 }
            completion: { _ in if !(self.shown && !self.covered) { self.isHidden = true } }
        if !on, field.isFirstResponder { letGo() }
    }

    // MARK: What it shows

    private var holding: Bool { !strip.isHidden }

    private func showState() {
        modes.modes = state.modes
        names.set(model: state.model, voice: state.voice, quiet: state.quiet)
        stop.isHidden = state.stop == nil || holding
        stop.isEnabled = state.stop?.on ?? false
        stop.accessibilityLabel = state.stop?.name
        plus.isEnabled = state.plus
        orb.shows = state.orb
        orbPlate.isHidden = !orb.lit
        send.accessibilityLabel = state.send.name
        showWords()
        grow()
    }

    private func showWords() {
        let empty = text.isEmpty
        hint.text = orb.held && orb.shows.state != "sending" ? "Release to send" : state.hint
        hint.isHidden = !empty
        field.accessibilityHint = hint.text
        send.isHidden = empty && !state.files
        send.isEnabled = state.send.on || !empty
        paintSend()
        let talking = (state.orb.mode == "conversation" && state.orb.state == "listening") || orb.held
        wave.isHidden = !talking || !send.isHidden
    }

    private func paint() {
        overrideUserInterfaceStyle = look.dark ? .dark : .light
        if turned != look.dark {
            turned = look.dark
            for plate in [modes, names, strip, plusPlate, box, orbPlate] { plate.turn(overrideUserInterfaceStyle) }
            // The pieces are drawn by their group, and it too keeps the look it had.
            group.effect = nil
            group.effect = BoxPlate.together()
        }
        ground.colour = look.chat
        for view in [modes, names, stop, strip, orb, wave] as [BoxPainted] { view.paint(look) }
        plus.tintColor = look.ink
        field.textColor = look.ink
        field.tintColor = look.lit
        field.keyboardAppearance = look.dark ? .dark : .light
        hint.textColor = look.faint.readable(on: look.fill, ink: look.ink)
        paintSend()
    }

    /// Fire's Send. Words the page hasn't heard of yet can be sent all the same, so it doesn't wait for the page to say so.
    private func paintSend() {
        let now = FireLook.Send.state(state.send.state.isEmpty && send.isEnabled ? "ready" : state.send.state, on: send.isEnabled)
        send.tintColor = look[now.ink]
        send.backgroundColor = now.fill.map { look[$0] }
        send.layer.borderColor = look[now.edge].cgColor
    }

    private func fonts() {
        field.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .fire(FireLook.Letter.field), compatibleWith: traitCollection)
        hint.font = field.font
    }

    // MARK: The orb

    private func orbSaid(_ what: BoxOrb.Said) {
        switch what {
        case .tap: bridge?.orb()
        case .down:
            bridge?.hold("down")
            hold(true)
        case let .over(on): strip.reached = on
        case .up, .cancel:
            bridge?.hold(what == .up ? "up" : "cancel")
            hold(false)
        }
    }

    private func hold(_ on: Bool) {
        strip.reached = false
        strip.isHidden = !on
        orbPlate.isHidden = !orb.lit
        for view in [modes, names] { view.isHidden = on }
        stop.isHidden = state.stop == nil || holding
        showWords()
        setNeedsLayout()
    }

    // MARK: Layout

    private func boxWidth(_ width: CGFloat) -> CGFloat {
        max(Size.round, width - inset.left - inset.right - Size.side - Size.round - Size.gap - Size.column)
    }

    /// What the words leave at the field's end for Send.
    private var end: CGFloat { send.isHidden ? 0 : Size.round }

    private var inset: UIEdgeInsets { UIEdgeInsets(top: 0, left: superview?.safeAreaInsets.left ?? 0, bottom: 0, right: superview?.safeAreaInsets.right ?? 0) }

    private func wordsHeight(_ width: CGFloat) -> CGFloat {
        field.sizeThatFits(CGSize(width: boxWidth(width) - end, height: .greatestFiniteMagnitude)).height
    }

    private func boxHeight(_ width: CGFloat) -> CGFloat {
        min(max(Size.round, ceil(wordsHeight(width))), ceil((field.font?.lineHeight ?? 20) * Size.lines) + 24)
    }

    /// Between the modes and Stop, whose place is kept free for it.
    private func namesRoom(_ width: CGFloat) -> (x: CGFloat, width: CGFloat) {
        let start = inset.left + Size.side + modes.width + Size.gap
        return (start, max(0, width - inset.right - Size.column - Size.gap - Size.round - start))
    }

    /// How high the box is at this width: the page leaves it this much room.
    func wantedHeight(width: CGFloat) -> CGFloat {
        Size.clear + max(Size.orb, Size.round + Size.gap + (width > 0 ? boxHeight(width) : Size.round)) + Size.clear
    }

    private var laidWidth: CGFloat = 0

    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.width != laidWidth {
            laidWidth = bounds.width
            Task { self.grow() }  // the phone was turned: the words take other lines, after this pass
        }
        // The wheel has a column of its own at the right; both rows end before it.
        let left = inset.left + Size.side, right = bounds.width - inset.right - Size.column, foot = bounds.height - Size.clear
        guard right - left > 150 else { return }
        group.frame = bounds
        ground.frame = CGRect(x: 0, y: -BoxFade.over, width: bounds.width, height: bounds.height + BoxFade.over)

        let height = boxHigh, upper = foot - height - Size.gap - Size.round
        modes.frame = CGRect(x: left, y: upper, width: modes.width, height: Size.round)
        strip.frame = CGRect(x: left, y: upper, width: right - left, height: Size.round)
        let room = namesRoom(bounds.width)
        names.frame = CGRect(x: room.x, y: upper, width: room.width, height: Size.round)

        orb.frame = CGRect(x: right + Size.clear, y: foot - Size.orb, width: Size.orb, height: Size.orb)
        orbPlate.frame = orb.frame
        plusPlate.frame = CGRect(x: left, y: foot - Size.round, width: Size.round, height: Size.round)
        plus.frame = plusPlate.bounds
        box.frame = CGRect(x: plusPlate.frame.maxX + Size.gap, y: foot - height, width: boxWidth(bounds.width), height: height)

        let wide = box.frame.width, edge = (Size.round - Size.send) / 2
        field.frame = CGRect(x: 0, y: 0, width: wide - end, height: height)
        send.frame = CGRect(x: wide - Size.send - edge, y: height - Size.send - edge, width: Size.send, height: Size.send)
        stop.frame = CGRect(x: right - Size.round, y: upper, width: Size.round, height: Size.round)

        let side = field.textContainerInset.left + field.textContainer.lineFragmentPadding
        let line = wide - side - (send.isHidden ? side : Size.round)
        hint.frame = CGRect(x: side, y: height - Size.round, width: line, height: Size.round)
        // The wave has what the hint leaves it.
        let waves = min(Size.wave, line - hint.intrinsicContentSize.width - Size.gap)
        wave.frame = CGRect(x: side + line - max(0, waves), y: height - Size.round, width: waves < Size.leastWave ? 0 : waves, height: Size.round)
        let near = Size.clear / 2
        orb.reach = UIEdgeInsets(top: near, left: near, bottom: near, right: near)
        orb.stripBottom = strip.frame.maxY - orb.frame.minY
    }

    /// Only its own pieces that are in sight take a finger, each asked by name. Anything else here, of the box's or of the
    /// system's, is not in the way: there the page has it.
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard !isHidden, isUserInteractionEnabled, alpha > 0.01 else { return nil }
        for piece in [orb, stop, box, plusPlate, names, modes] as [UIView] {
            guard let hit = piece.hitTest(piece.convert(point, from: self), with: event) else { continue }
            if event?.type == .touches { touchedSoon() }
            return hit
        }
        return nil
    }

    private var lastTouch = Date.distantPast
    /// A finger here closes the page's open list, as one on the page does. Asked twice for one finger.
    private func touchedSoon() {
        guard lastTouch.timeIntervalSinceNow < -0.3 else { return }
        lastTouch = Date()
        bridge?.touched()
    }
}

/// The message itself. Its pastes are the page's to look at: a long one becomes a file, hidden characters go.
///
/// The phone's pasteboard is a service of its own, and it can take for ever to answer. Nothing here waits for it on the
/// main thread: not the keyboard as it comes up, not the Paste item, not a paste.
final class BoxField: UITextView {
    var onPaste: (String) -> Void = { _ in }
    var onFiles: ([NSItemProvider], String?) -> Void = { _, _ in }
    /// The chat in front: a paste is for the one it was made in.
    var chat: () -> String? = { nil }
    private static let pasteboard = DispatchQueue(label: "Fire.pasteboard", qos: .userInitiated)

    init() {
        super.init(frame: .zero, textContainer: nil)
        backgroundColor = .clear
        isScrollEnabled = false
        textContainerInset = UIEdgeInsets(top: 11, left: 11, bottom: 11, right: 7)
        // The keyboard's grey guesses would stand in the message until taken; the words in it are only the user's.
        inlinePredictionType = .no
        allowsEditingTextAttributes = false
        showsHorizontalScrollIndicator = false
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    /// Words only, no stickers or Genmoji. Left to itself a text view finds out by putting a picture on the pasteboard,
    /// each time it takes the keyboard.
    @available(iOS 18.0, *)
    override var supportsAdaptiveImageGlyph: Bool {
        get { false }
        set {}
    }

    /// The same question, as the keyboard also asks it without the one above. UIKit's own name for it.
    @objc(_supportsImagePaste) func takesPictures() -> Bool { false }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        switch action {
        case #selector(paste(_:)): isEditable
        case #selector(pasteAndMatchStyle(_:)): false  // UIKit looks at the pasteboard for it; here it is the same as Paste
        default: super.canPerformAction(action, withSender: sender)
        }
    }

    override func paste(_ sender: Any?) {
        let chat = chat()
        Self.pasteboard.async { [weak self] in
            let board = UIPasteboard.general
            nonisolated(unsafe) let files = !board.hasStrings && board.hasImages ? board.itemProviders : []
            let text = files.isEmpty ? board.string : nil
            DispatchQueue.main.async {
                if !files.isEmpty { self?.onFiles(files, chat) } else if let text, self?.chat() == chat { self?.insert(text) }
            }
        }
    }

    private func insert(_ raw: String) {
        let text = raw.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        if Self.plain(text), let range = selectedTextRange { replace(range, withText: text) } else { onPaste(text) }
    }

    /// Short and with nothing hidden in it: the field can take it itself, and take it back.
    static func plain(_ text: String) -> Bool {
        text != "\n" && text.utf8.count < 32 * 1024 && text.unicodeScalars.allSatisfy { scalar in
            switch scalar.properties.generalCategory {
            case .format, .privateUse, .unassigned, .surrogate, .lineSeparator, .paragraphSeparator: false
            case .control: scalar == "\n" || scalar == "\t"
            default: !scalar.properties.isVariationSelector
            }
        }
    }
}
