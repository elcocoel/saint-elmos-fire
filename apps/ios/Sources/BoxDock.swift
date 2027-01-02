import UIKit

/// The message box and the voice controls, over the page's place for them.
@MainActor
final class BoxDock: UIView, UITextViewDelegate {
    enum Size {
        static let side: CGFloat = 12, gap: CGFloat = 8
        /// A finger's size: every button is at least this.
        static let round: CGFloat = 44
        /// The row of the words, with one line in them. The context's meter is at its foot, with a step of room under it, and the
        /// line stands in the middle of what is left over the meter.
        static let row = round + FireLook.Row.more, foot = FireLook.Meter.height + FireLook.Row.more
        static let orb = FireLook.Wheel.size, send = FireLook.Send.size
        /// Fire's wheel, a little smaller here than the page draws it, for the voice bay's left column beside it.
        static let scale: CGFloat = 88 / orb, wheel = orb * scale
        /// The clear space round the wheel's ring, which is there when the ring isn't lit too.
        static let clear: CGFloat = 12
        static let column = wheel + 2 * clear
        /// What the voice bay's left column (BoxAside) takes from the rows.
        static let aside: CGFloat = 40
        /// The same in a phone's layout: the names have the rest.
        static let slimAside: CGFloat = 30
        static let wave: CGFloat = 96, leastWave: CGFloat = 28
        static let lines: CGFloat = 6
        /// A pane no wider than this has the phone's layout to the point; in a wider one the names keep their own width.
        static let phone: CGFloat = 480
    }

    weak var bridge: BoxBridge?
    var state = BoxWord.State() { didSet { if state != oldValue { showState() } } }
    var look = BoxLook() { didSet { if look != oldValue { paint() } } }
    var heard = BoxWave.Said() { didSet { wave.said = heard } }
    var covered = false { didSet { if covered != oldValue { fade() } } }
    /// Something of the page's (a list, a notice) stands just over the box: nothing of the box lies on it.
    var near = false { didSet { if near != oldValue { ground.low = near } } }
    var takes = false
    /// The pane it stands in, in the tablet's layout: how wide that is, and the chat's words in it. Nil in the phone's: the screen.
    var pane: (width: CGFloat, words: CGFloat)? {
        didSet { if pane?.width != oldValue?.width || pane?.words != oldValue?.words { setNeedsLayout(); if shown { grow() } } }
    }
    private var shown = false
    private var waiting: [() -> Void] = []
    private var quiet: DispatchWorkItem?
    private var writing = false
    private var turned: Bool?

    private let modes = BoxFold(id: "box.mode", face: .init(icon: .mic))
    private let permission = BoxFold(id: "box.permission", face: .init(icon: .settings))
    private let meter = BoxMeter()
    private let names = BoxNames()
    private let stop = BoxStop()
    private let stopPlate = BoxPlate(corner: FireLook.Stop.height / 2)
    private let strip = BoxStrip()
    private let group = BoxPlate.group()
    private let ground = BoxFade()
    private let plus = UIButton(type: .system)
    private let plusPlate = BoxPlate(answers: true)
    private let box = BoxPlate(corner: Size.row / 2)
    private let orbPlate = BoxPlate(corner: FireLook.Wheel.size / 2)
    private let field = BoxField()
    /// What the words are seen through: in the box's own edges, and while they scroll never past the last whole line.
    private let words = BoxPage()
    private let hint = UILabel()
    private let wave = BoxWave()
    private let send = UIButton(type: .custom)
    private let orb = BoxOrb()
    private let aside = BoxAside()
    private lazy var pickers = BoxPickers(dock: self)

    init() {
        super.init(frame: .zero)
        isHidden = true
        clipsToBounds = false
        tall.isActive = true
        addSubview(ground)
        addSubview(group)
        for view in [modes, permission, stopPlate, names, strip, plusPlate, box, orbPlate] { group.contentView.addSubview(view) }
        plusPlate.contentView.addSubview(plus)
        words.addSubview(field)
        for view in [words, hint, wave, meter, send] { box.contentView.addSubview(view) }
        // The wave's line is the box's too: a tap there is one on the words.
        box.contentView.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(write(from:))))
        for view in [stop, orb, aside] { addSubview(view) }
        aside.press = { [weak self] in self?.bridge?.press($0) }
        modes.choose = { [weak self] in self?.bridge?.mode($0) }
        permission.choose = { [weak self] in self?.bridge?.permission($0) }
        permission.opens = { [weak self] in self?.bridge?.permission(nil) }
        names.press = { [weak self] in self?.bridge?.press($0) }
        stop.addAction(UIAction { [weak self] _ in self?.bridge?.press("stop") }, for: .touchUpInside)
        send.addAction(UIAction { [weak self] _ in self?.bridge?.send() }, for: .touchUpInside)
        for view in [strip, stop, stopPlate] { view.isHidden = true }
        stop.alpha = 0
        stopPlate.stands(false)
        field.delegate = self
        field.onPaste = { [weak self] in self?.bridge?.paste($0) }
        field.onFiles = { [weak self] in self?.pickers.paste($0, $1) }
        field.chat = { [weak self] in self?.bridge?.chat }
        field.keys = { [weak self] in self?.bridge?.keys }
        field.pressed = { [weak self] in self?.bridge?.key($0) }
        field.newLine = { [weak self] in self?.bridge?.enter(shift: true) }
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

    @objc private func write(from tap: UITapGestureRecognizer) {
        if line > 0, tap.location(in: box).y > words.frame.maxY { field.becomeFirstResponder() }
    }

    /// The page's words for a chat, whole.
    func write(_ text: String, caret: NSRange?, takes: Bool) {
        waiting = []
        writing = true
        if field.text != text { field.text = text }
        field.light = nil
        field.away = false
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
        field.types()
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
        if next != field.selectedRange, next.location + next.length <= text.utf16.count { field.selectedRange = next }
        writing = false
        field.undoManager?.removeAllActions()
        wordsChanged()
        if caret != nil, !field.away { field.scrollRangeToVisible(field.selectedRange) }
        field.rest()
    }

    /// The end of the dictated words that may still change stands in the chat's lighter tone. Only the colour: the words, the
    /// caret and the keyboard's own state stay.
    func lighten(_ range: NSRange?) { field.light = range }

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
        field.types()
        return true
    }

    func textViewDidChange(_ textView: UITextView) {
        guard !writing else { return }
        field.away = false
        wordsChanged()
        if textView.markedTextRange == nil { bridge?.changed() }
        if !waiting.isEmpty { freeSoon() }
    }

    func textViewDidChangeSelection(_ textView: UITextView) {
        guard !writing else { return }
        field.away = false
        if textView.markedTextRange == nil { bridge?.caretMoved() }
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) { field.rest() }

    func scrollViewWillEndDragging(_ scrollView: UIScrollView, withVelocity velocity: CGPoint, targetContentOffset: UnsafeMutablePointer<CGPoint>) {
        targetContentOffset.pointee.y = field.whole(targetContentOffset.pointee.y)
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate: Bool) { if !willDecelerate { field.stays() } }
    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { field.stays() }

    func textViewDidBeginEditing(_ textView: UITextView) { bridge?.typing(true) }
    func textViewDidEndEditing(_ textView: UITextView) {
        settle()
        bridge?.typing(false)
    }

    func letGo() { field.resignFirstResponder() }
    var types: Bool { field.isFirstResponder }
    func type() { field.becomeFirstResponder() }

    private func wordsChanged() {
        field.lines()
        showWords()
        grow()
    }

    /// As high as the words ask, and the page is told. All that depends on the room is chosen here: a pass of layout only
    /// places the pieces. One that changed a button or the field could ask for the next pass, and that one for another.
    /// A box in sight goes there in one movement: up from its foot, with the upper row on it.
    private func grow() {
        let width = pane?.width ?? superview?.bounds.width ?? bounds.width
        boxHigh = boxHeight(width)
        let long = wordsHeight(width) > boxHigh - line + 1
        if field.isScrollEnabled != long { field.isScrollEnabled = long }
        words.whole = long ? field.textContainerInset : .zero
        let room = namesRoom(width).width
        let moves = moves && laidWidth == width
        if moves, room != names.room { names.fades() }
        names.fit(room)
        let now = wantedHeight(width: width)
        let place = {
            self.setNeedsLayout()
            if self.tall.constant != now { self.tall.constant = now }
            self.superview?.layoutIfNeeded()
        }
        if moves, now != tall.constant || room != names.bounds.width {
            Self.spring(place)
        } else { place() }
        field.rest()
        bridge?.height(now)
    }

    /// In sight, and the user takes movement.
    private var moves: Bool { shown && !isHidden && window != nil && !UIAccessibility.isReduceMotionEnabled }

    /// The system's own spring. One that begins while the last still goes on takes over from where that is, at its speed:
    /// words that come twice a second are one movement.
    private static func spring(_ change: @escaping () -> Void, done: @escaping () -> Void = {}) {
        UIView.animate(springDuration: 0.5, bounce: 0, options: [.beginFromCurrentState, .allowUserInteraction], animations: change) { _ in done() }
    }

    /// Stop comes out of the names' piece and goes back into it: pieces of one glass, which part and merge by themselves.
    private func showStop() {
        let on = state.stop != nil && !holding
        guard on != stopStands else { return }
        stopStands = on
        let look = { self.stop.alpha = on ? self.stop.standing : 0; self.stopPlate.stands(on) }
        let over = { if !self.stopStands { self.stop.isHidden = true; self.stopPlate.isHidden = true } }
        if on { (stop.isHidden, stopPlate.isHidden) = (false, false) }
        if moves, !letsGo { Self.spring(look, done: over) } else { look(); over() }
    }
    private var stopStands = false
    private var letsGo = false

    private var boxHigh = Size.row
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
        if !on, field.isFirstResponder { bridge?.covers(shown) }
    }

    // MARK: What it shows

    private var holding: Bool { !strip.isHidden }

    private func showState() {
        showFolds()
        meter.said = state.context
        stop.isEnabled = state.stop?.on ?? false
        showStop()
        names.set(model: state.model, voice: state.voice, quiet: state.quiet)
        stop.accessibilityLabel = state.stop?.name
        stop.text = state.stop?.text ?? ""
        plus.isEnabled = state.plus
        orb.shows = state.orb
        aside.said = state.aside
        aside.isHidden = state.aside == nil
        orbPlate.isHidden = !orb.lit
        send.accessibilityLabel = state.send.name
        showWords()
        grow()
    }

    /// The speaking modes and the permission, each under one circle with the chosen one's icon.
    private func showFolds() {
        let mode = state.modes.first(where: \.chosen)
        modes.set(.init(icon: .mode(mode?.id ?? state.orb.mode), lit: mode != nil, name: "Voice mode", value: mode?.name ?? ""),
                  state.modes.map { .init(id: $0.id, name: $0.name, icon: .mode($0.id), chosen: $0.chosen, on: $0.on) })
        let said = state.permission, ink = { (mode: String) in mode == "full-access" ? FireLook.Permission.full : FireLook.Permission.ink }
        // Only Fire's four have icons in its list; another app's choices are its own words.
        permission.set(.init(icon: .permission(said?.mode ?? ""), ink: ink(said?.mode ?? ""), name: said?.name ?? "Permissions"),
                       (said?.choices ?? []).map { .init(id: $0.id, name: $0.name, icon: $0.mode.isEmpty ? nil : .permission($0.mode), chosen: $0.chosen, on: $0.on,
                                                         ink: $0.mode == "full-access" ? FireLook.Permission.full : nil) })
    }

    /// Spaces and empty lines are no message, to the page as here: a kept draft of nothing else would hide the hint and the
    /// voice's picture, and show a Send that sends nothing.
    private var blank: Bool { text.allSatisfy(\.isWhitespace) }

    /// Fire listens, and goes on until it is told otherwise: an open microphone, or dictation.
    private var listens: Bool { ["conversation", "dictation"].contains(state.orb.mode) && state.orb.state == "listening" }
    /// While it listens the wave is always there: in an empty box all of it, and under words a line of its own, with Send.
    private var line: CGFloat { listens && !blank ? (Size.row + Size.send) / 2 - 2 : 0 }

    private func showWords() {
        let empty = blank
        hint.text = orb.held && orb.shows.state != "sending" ? "Release to send" : state.hint
        hint.isHidden = listens || !empty || text.contains(where: \.isNewline)
        field.accessibilityHint = hint.text
        send.isHidden = empty && !state.files
        send.isEnabled = state.send.on || !empty
        paintSend()
        wave.isHidden = !listens && (!orb.held || !send.isHidden)
    }

    private func paint() {
        overrideUserInterfaceStyle = look.dark ? .dark : .light
        if turned != look.dark {
            turned = look.dark
            for plate in [modes, permission, stopPlate, names, strip, plusPlate, box, orbPlate] { plate.turn(overrideUserInterfaceStyle) }
            // The pieces are drawn by their group, and it too keeps the look it had.
            group.effect = nil
            group.effect = BoxPlate.together()
        }
        ground.colour = look.chat
        for view in [modes, permission, names, stop, strip, orb, wave, aside, meter] as [BoxPainted] { view.paint(look) }
        plus.tintColor = look.ink
        field.paint(look)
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
        let metrics = UIFontMetrics(forTextStyle: .body)
        field.font = metrics.scaledFont(for: .fire(FireLook.Letter.field), compatibleWith: traitCollection)
        field.high = metrics.scaledValue(for: FireLook.Letter.fieldLine, compatibleWith: traitCollection).rounded()
        field.lines()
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
        letsGo = true  // a hold changes the row at once, under the finger
        defer { letsGo = false }
        strip.reached = false
        strip.isHidden = !on
        orbPlate.isHidden = !orb.lit
        for view in [modes, permission, names] { view.isHidden = on }
        showStop()
        showWords()
        setNeedsLayout()
    }

    // MARK: Layout

    /// The wheel's column, and the voice bay's left column beside it when the page has one.
    private func column(_ width: CGFloat) -> CGFloat { Size.column + (state.aside == nil ? 0 : asideRoom(width)) }

    private func asideRoom(_ width: CGFloat) -> CGFloat { width > Size.phone ? Size.aside : Size.slimAside }

    private func boxWidth(_ width: CGFloat) -> CGFloat {
        max(Size.round, width - inset.left - inset.right - Size.side - Size.round - Size.gap - column(width))
    }

    /// What the words leave at the field's end for Send.
    private var end: CGFloat { send.isHidden || line > 0 ? 0 : Size.row }

    /// A folding phone's clock and camera stand along the box's side of the screen: how much room it has under them.
    struct Beside: Equatable {
        var strip: SideStrip
        var room: CGFloat
        /// It stands over a camera at the bottom, as on the keyboard, and not beside it.
        var over = true
    }
    var beside: Beside? { didSet { if beside != oldValue { setNeedsLayout(); Task { self.grow() } } } }
    /// It stands beside a sign, or would reach one even with one line: then it ends before them, and stays in its row.
    private var tight: Bool { beside.map { !$0.over || $0.room < Size.clear + Size.round + Size.gap + Size.row + Size.clear } ?? false }

    private var inset: UIEdgeInsets {
        var edges = UIEdgeInsets.zero
        if let pane {
            // No wider than the chat's words, and in the middle as they are.
            let side = max(0, ((pane.width - pane.words) / 2 - Size.side).rounded(.down))
            (edges.left, edges.right) = (side, side)
        } else if let safe = superview?.safeAreaInsets {
            (edges.left, edges.right) = (safe.left, safe.right)
        }
        if let strip = beside?.strip {
            if pane == nil { if strip.right { edges.right = 0 } else { edges.left = 0 } }
            if tight { if strip.right { edges.right = max(edges.right, strip.wide) } else { edges.left = max(edges.left, strip.wide) } }
        }
        return edges
    }

    private func wordsHeight(_ width: CGFloat) -> CGFloat {
        field.sizeThatFits(CGSize(width: boxWidth(width) - end, height: .greatestFiniteMagnitude)).height
    }

    private func boxHeight(_ width: CGFloat) -> CGFloat {
        let edges = field.textContainerInset.top + field.textContainerInset.bottom
        var most = field.high * Size.lines + edges + line
        // Under the signs it grows no higher than they leave it, and its words scroll.
        if let beside, !tight { most = min(most, beside.room - 2 * Size.clear - Size.round - Size.gap) }
        return min(max(Size.row, ceil(wordsHeight(width))) + line, most)
    }

    /// Where the names begin: after the modes' circle and the permission's.
    private var start: CGFloat { inset.left + Size.side + 2 * (Size.round + Size.gap) }

    /// Fire's long Stop where the names keep their whole width beside it; the round one where they don't.
    private func stopWidth(_ width: CGFloat) -> CGFloat {
        let long = stop.fullWidth
        return width - inset.right - column(width) - Size.gap - long - start >= names.whole ? long : Size.round
    }

    /// Between the circles and Stop, or the wheel's column while there is no Stop.
    private func namesRoom(_ width: CGFloat) -> (x: CGFloat, width: CGFloat) {
        let room = max(0, width - inset.right - column(width) - (state.stop == nil ? 0 : Size.gap + stopWidth(width)) - start)
        // Beside Stop on the narrowest there may be less than a finger's width left: then the names are away until it goes.
        return (start, room < Size.round ? 0 : pane != nil && width > Size.phone ? min(room, names.whole) : room)
    }

    /// How high the box is at this width: the page leaves it this much room.
    func wantedHeight(width: CGFloat) -> CGFloat {
        Size.clear + max(Size.wheel, Size.round + Size.gap + (width > 0 ? boxHeight(width) : Size.row)) + Size.clear
    }

    private var laidWidth: CGFloat = 0

    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.width != laidWidth {
            laidWidth = bounds.width
            Task { self.grow() }  // the phone was turned, or the pane is another: the words take other lines, after this pass
        }
        // The wheel has a column of its own at the right; both rows end before it.
        let left = inset.left + Size.side, right = bounds.width - inset.right - column(bounds.width), foot = bounds.height - Size.clear
        guard right - left > 150 else { return }
        group.frame = bounds
        ground.frame = CGRect(x: 0, y: -BoxFade.over, width: bounds.width, height: bounds.height + BoxFade.over)

        let height = boxHigh, upper = foot - height - Size.gap - Size.round
        modes.frame = CGRect(x: left, y: upper, width: Size.round, height: Size.round)
        permission.frame = modes.frame.offsetBy(dx: Size.round + Size.gap, dy: 0)
        strip.frame = CGRect(x: left, y: upper, width: right - left, height: Size.round)
        let room = namesRoom(bounds.width)
        names.frame = CGRect(x: room.x, y: upper, width: room.width, height: Size.round)

        let wheel = bounds.width - inset.right - Size.column
        // Fire's wheel as it is, drawn smaller: in the middle of the rows' height, against the clear at the right.
        orb.bounds = CGRect(x: 0, y: 0, width: Size.orb, height: Size.orb)
        orb.center = CGPoint(x: wheel + Size.clear + Size.wheel / 2, y: foot - (Size.round + Size.gap + Size.row) / 2)
        orb.transform = CGAffineTransform(scaleX: Size.scale, y: Size.scale)
        orbPlate.frame = orb.frame
        // The column stands in the middle between the rows' end and the wheel's disc, and level with the wheel.
        let disc = orb.frame.minX + (Size.orb - FireLook.Wheel.face) / 2 * Size.scale, middle = (right + disc) / 2
        let rest = Size.round + Size.gap + Size.row + 2 * Size.clear  // the box's height at rest: a third of it for each
        // In a phone's layout it is nearer the wheel, and answers less far to that side: the wheel keeps its own.
        aside.trim = (Size.aside - asideRoom(bounds.width)) / 2
        aside.frame = CGRect(x: middle - Size.round / 2, y: orb.center.y - rest / 2, width: Size.round - aside.trim, height: rest)
        plusPlate.frame = CGRect(x: left, y: foot - (Size.row + Size.round) / 2, width: Size.round, height: Size.round)
        plus.frame = plusPlate.bounds
        box.frame = CGRect(x: plusPlate.frame.maxX + Size.gap, y: foot - height, width: boxWidth(bounds.width), height: height)

        let wide = box.frame.width, edge = (Size.row - Size.send) / 2
        words.frame = CGRect(x: 0, y: 0, width: wide - end, height: height - self.line)
        field.frame = words.bounds
        send.frame = CGRect(x: wide - Size.send - edge, y: height - Size.send - edge, width: Size.send, height: Size.send)
        // At the box's middle, as in Fire's folded box: Send is clear of it.
        let meters = CGSize(width: FireLook.Meter.width, height: FireLook.Meter.height)
        meter.frame = CGRect(x: (wide - meters.width) / 2, y: height - Size.foot, width: meters.width, height: meters.height)
        let stopWide = stopWidth(bounds.width)
        stop.square = stopWide == Size.round
        stop.frame = CGRect(x: right - stopWide, y: upper, width: stopWide, height: Size.round)
        let spare = (Size.round - FireLook.Stop.height) / 2
        stopPlate.frame = stop.frame.insetBy(dx: stop.square ? spare : 0, dy: spare)

        let side = field.textContainerInset.left + field.textContainer.lineFragmentPadding
        let free = wide - side - (send.isHidden ? side : Size.row)
        hint.frame = CGRect(x: side, y: height - Size.row, width: free, height: Size.row - Size.foot)
        wave.frame = CGRect(x: 0, y: height - Size.row, width: 0, height: Size.row - Size.foot)
        if listens {
            // In the middle of an empty box; beside Send it begins where the words do.
            let room = send.isHidden ? wide - 2 * Size.gap : send.frame.minX - 2 * Size.gap, full = min(FireLook.Wave.width, room)
            (wave.frame.origin.x, wave.frame.size.width) = (send.isHidden ? (wide - full) / 2 : min(side - FireLook.Wave.start, Size.gap + room - full), full)
        } else {
            // The wave of a held button has what the hint leaves it.
            let waves = min(Size.wave, free - hint.intrinsicContentSize.width - Size.gap)
            if waves >= Size.leastWave { (wave.frame.origin.x, wave.frame.size.width) = (side + free - waves, waves) }
        }
        let near = Size.clear / 2
        let reach = near / Size.scale  // in the wheel's own measure, which is drawn smaller
        orb.reach = UIEdgeInsets(top: reach, left: reach, bottom: reach, right: reach)
        orb.stripBottom = (strip.frame.maxY - orb.frame.minY) / Size.scale
    }

    /// Only its own pieces that are in sight take a finger, each asked by name. Anything else here, of the box's or of the
    /// system's, is not in the way: there the page has it.
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard !isHidden, isUserInteractionEnabled, alpha > 0.01 else { return nil }
        for piece in [aside, orb, stop, box, plusPlate, names, permission, modes] as [UIView] {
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
        // As much over a line as between it and the meter. A line has its spare room over the letters: they stand in the middle.
        let over = (BoxDock.Size.row - BoxDock.Size.foot - high) / 2 - 0.5
        textContainerInset = UIEdgeInsets(top: over, left: 11, bottom: BoxDock.Size.row - high - over, right: 7)
        // The keyboard's grey guesses would stand in the message until taken; the words in it are only the user's.
        inlinePredictionType = .no
        allowsEditingTextAttributes = false
        showsHorizontalScrollIndicator = false
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    /// The height of a line: the page's own, whatever letters stand in it.
    var high: CGFloat = 22

    private var line: [NSAttributedString.Key: Any] {
        let style = NSMutableParagraphStyle()
        (style.minimumLineHeight, style.maximumLineHeight) = (high, high)
        return [.paragraphStyle: style]
    }

    /// The words to come have that line, and the ink, also beside the light end. A text view forgets it with each new text
    /// and each move of the caret.
    func types() { typingAttributes.merge(line.merging([.foregroundColor: ink]) { $1 }) { $1 } }

    private var ink = UIColor.label, faint = UIColor.secondaryLabel
    /// Where the words stand that may still change.
    var light: NSRange? { didSet { tone() } }

    func paint(_ look: BoxLook) {
        (ink, faint) = (look.ink, look.faint.readable(on: look.fill, ink: look.ink))
        textColor = ink
        tone()
    }

    /// Each word in its tone. Touches only those that have another.
    private func tone() {
        let all = NSRange(location: 0, length: textStorage.length)
        let light = light.map { NSIntersectionRange($0, all) } ?? NSRange()
        var wrong: [(NSRange, UIColor)] = []
        for (part, colour) in [(NSRange(location: 0, length: light.location), ink), (light, faint),
                               (NSRange(location: NSMaxRange(light), length: all.length - NSMaxRange(light)), ink)] where part.length > 0 {
            textStorage.enumerateAttribute(.foregroundColor, in: part) { has, range, _ in
                if has as? UIColor != colour { wrong.append((range, colour)) }
            }
        }
        guard !wrong.isEmpty else { return }
        textStorage.beginEditing()
        for (range, colour) in wrong { textStorage.addAttribute(.foregroundColor, value: colour, range: range) }
        textStorage.endEditing()
    }

    /// Every word has it: the ones that came another way are given it. Not while a word is being composed.
    func lines() {
        guard textStorage.length > 0, markedTextRange == nil else { return }
        let all = NSRange(location: 0, length: textStorage.length)
        var has = NSRange()
        let style = textStorage.attribute(.paragraphStyle, at: 0, longestEffectiveRange: &has, in: all) as? NSParagraphStyle
        if style?.minimumLineHeight != high || has != all { textStorage.addAttributes(line, range: all) }
    }

    /// The nearest place to scroll to where a whole line is at the top.
    func whole(_ y: CGFloat) -> CGFloat {
        let most = max(0, contentSize.height - bounds.height)
        return min(most, max(0, (y / high).rounded() * high))
    }

    /// The user scrolled away from the caret: words that come leave the view where it is.
    var away = false
    func stays() {
        guard isScrollEnabled, let end = selectedTextRange?.end else { return away = false }
        away = !bounds.contains(CGPoint(x: bounds.midX, y: caretRect(for: end).midY))
    }

    private var resting = false
    /// Scrolled by a finger it goes as the finger says, and stops at a whole line. Scrolled for the caret, which the system
    /// brings just into sight, the caret's line is whole too.
    func rest() {
        guard isScrollEnabled, !resting, !isTracking, !isDragging, !isDecelerating, bounds.height > 0 else { return }
        resting = true
        defer { resting = false }
        var top = whole(contentOffset.y)
        if !away, let end = selectedTextRange?.end, isFirstResponder || selectedRange.location == text.utf16.count {
            let at = ((caretRect(for: end).midY - textContainerInset.top) / high).rounded(.down) * high
            let seen = bounds.height - textContainerInset.top - textContainerInset.bottom
            top = whole(min(at, max(at + high - seen, top)))
        }
        if abs(top - contentOffset.y) > 0.1 { contentOffset.y = top }
    }

    // MARK: A real keyboard, on an iPad

    /// The keys that are Fire's while the user types, and whether a list of the page's is open. Nil: none are.
    var keys: () -> BoxKeys? = { nil }
    var pressed: (BoxKeys.Key) -> Void = { _ in }
    var newLine: () -> Void = {}
    /// Keys the page has, until they are up again: the field hears neither end of them.
    private var theirs: Set<UIKeyboardHIDUsage> = []
    private var commands: (keys: BoxKeys, all: [UIKeyCommand])?
    private var last: (key: BoxKeys.Key, at: CFTimeInterval)?

    override var keyCommands: [UIKeyCommand]? {
        guard let keys = keys(), markedTextRange == nil else { return super.keyCommands }
        if commands?.keys != keys { commands = (keys, keys.commands(#selector(command(_:)))) }
        return (super.keyCommands ?? []) + (commands?.all ?? [])
    }

    @objc private func command(_ command: UIKeyCommand) { BoxKeys.Key(command).map(press) }

    /// A key that comes both ways, as a command and as a press, is one.
    private func press(_ key: BoxKeys.Key) {
        let now = CACurrentMediaTime()
        if let last, last.key.code == key.code, last.key.flags == key.flags, now - last.at < 0.05 { return }
        last = (key, now)
        pressed(key)
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        var own = presses
        if let keys = keys(), markedTextRange == nil {
            for press in presses {
                guard let key = press.key else { continue }
                if keys.takes(key) { BoxKeys.Key(key).map(self.press) }
                else if key.code == "Enter", key.modifierFlags.intersection(.chord) == .shift { newLine() }
                else { continue }
                theirs.insert(key.keyCode)
                own.remove(press)
            }
        }
        if !own.isEmpty { super.pressesBegan(own, with: event) }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let own = presses.filter { press in press.key.map { theirs.remove($0.keyCode) == nil } ?? true }
        if !own.isEmpty { super.pressesEnded(own, with: event) }
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let own = presses.filter { press in press.key.map { theirs.remove($0.keyCode) == nil } ?? true }
        if !own.isEmpty { super.pressesCancelled(own, with: event) }
    }

    /// Words only, no stickers or Genmoji. Left to itself a text view finds out by putting a picture on the pasteboard,
    /// each time it takes the keyboard.
    @available(iOS 18.0, *)
    override var supportsAdaptiveImageGlyph: Bool {
        get { false }
        set {}
    }

    // The keyboard also asks it without the one above: would this field take a picture that is pasted? If so the emoji
    // keyboard has stickers.
    // UIKit puts a picture on the pasteboard and asks who takes a paste, from nobody in particular: not this field. A paste
    // of the user's has a sender. That UIKit goes to the pasteboard for it is its own doing, as in any app, and nothing
    // public stops it: BoxWatch is there for a pasteboard that never answers.
    override func target(forAction action: Selector, withSender sender: Any?) -> Any? {
        action == #selector(paste(_:)) && sender == nil ? nil : super.target(forAction: action, withSender: sender)
    }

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

/// Where the words are seen. Words that scroll end at a whole line, at the box's inner edges, above and below.
final class BoxPage: UIView {
    private let edge = CAGradientLayer()
    /// How far in the edges are; 0 while all of the words are there.
    var whole = UIEdgeInsets.zero { didSet { if whole != oldValue { layer.mask = whole != .zero ? edge : nil; setNeedsLayout() } } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        clipsToBounds = true
        edge.colors = [UIColor.clear, .clear, .black, .black, .clear, .clear].map(\.cgColor)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard whole != .zero, bounds.height > whole.top + whole.bottom else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        edge.frame = bounds
        // Where nothing is written: over the first line's letters, and under the last line.
        let high = bounds.height
        edge.locations = [0, whole.top, whole.top + 2, high - whole.bottom, high - whole.bottom + 3, high].map { NSNumber(value: Double($0 / high)) }
        CATransaction.commit()
    }
}
