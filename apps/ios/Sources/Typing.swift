import UIKit
import WebKit

/// Fire's page without the system's bar over the keyboard (its arrows and checkmark step through a web form's fields).
final class PageView: WKWebView {
    override var inputAccessoryView: UIView? { nil }

    /// A finger on another pane of the iPad's: the page would take the keyboard from the message box, which goes there
    /// with it. So for as long as a tap lasts the page doesn't.
    private var leaves: DispatchWorkItem?
    func leavesKeyboard() {
        leaves?.cancel()
        let over = DispatchWorkItem { [weak self] in self?.leaves = nil }
        leaves = over
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45, execute: over)
    }
    func takesKeyboard() {
        leaves?.cancel()
        leaves = nil
    }
    override var canBecomeFirstResponder: Bool { leaves == nil && super.canBecomeFirstResponder }
    override func becomeFirstResponder() -> Bool { leaves == nil && super.becomeFirstResponder() }
}

/// The two layouts Fire has: the phone's, with one chat and the message box over the whole width, and the tablet's, with the
/// rail, the list and panes. The page chooses, from the room the app says it has (packages/side-pane/src/phone.ts), and
/// everything of the app's that differs follows that choice: a folding phone has one closed and the other open.
enum FireLayout: String {
    case phone, pad
    /// For a page from before it chose: an iPad's app was always the tablet's, an iPhone's the phone's.
    @MainActor static var device: FireLayout { UIDevice.current.userInterfaceIdiom == .pad ? .pad : .phone }
}

/// How much room the window has: all of it, whatever the keyboard or the system's own strips take. So the layout it leads
/// to can never change it.
struct Room: Equatable {
    /// As the page has it (PHONE_EDGE; tools/test/phone-room.test.mts holds the two together).
    static let edge: CGFloat = 640
    var width: CGFloat, height: CGFloat
    /// iOS calls its height compact: a phone on its side, never an iPad's window however low.
    var low = false
    /// The clock, the camera and the battery stand along one side.
    var strip: SideStrip?

    /// The page's own rule, for as long as there is no page to ask.
    var layout: FireLayout { width <= Self.edge || (low && height <= Self.edge) ? .phone : .pad }
    var word: [String: Any] {
        var word: [String: Any] = ["word": "room", "width": Double(width), "height": Double(height), "low": low]
        if let strip {
            var signs: [String: Any] = ["side": strip.right ? "right" : "left",
                                        "wide": Double(strip.wide), "high": Double(strip.high),
                                        "left": Double(strip.corners.left), "right": Double(strip.corners.right)]
            if strip.top { signs["top"] = true }
            if let camera = strip.camera { signs["camera"] = ["wide": Double(camera.width), "high": Double(camera.height)] }
            word["strip"] = signs
        }
        return word
    }

    init(width: CGFloat, height: CGFloat, low: Bool = false) { (self.width, self.height, self.low) = (width, height, low) }
    @MainActor init(_ window: UIWindow) {
        self.init(width: window.bounds.width, height: window.bounds.height, low: window.traitCollection.verticalSizeClass == .compact)
    }
    /// Before there is a window: the scene it will be in.
    @MainActor static var scene: Room? {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return nil }
        let size = scene.coordinateSpace.bounds.size
        return .init(width: size.width, height: size.height, low: scene.traitCollection.verticalSizeClass == .compact)
    }
}

/// Where a folding phone has the clock, the camera and the battery: along one side of the screen, in the poses in which iOS
/// also puts an app's bars there (closed; open on its side). Held open upright they are in the corner at its top (`top`).
/// No other iPhone and no iPad has either. All of it is what iOS says.
struct SideStrip: Equatable {
    var right: Bool
    /// What the strip takes of the view's side: its safe area there. In the corner: how wide the signs are.
    var wide: CGFloat
    /// How far down from the view's top the signs reach.
    var high: CGFloat
    /// How far up from its bottom: closed and turned to its right side, the camera is there.
    var low: CGFloat = 0
    /// What the rounded corners at the top ask of a button there: with no clock over them, buttons stand in the corners.
    var corners = Corners()
    /// Nothing along the side: the signs stand in the corner alone, and the rest of the top is free.
    var top = false
    struct Corners: Equatable { var left: CGFloat = 0, right: CGFloat = 0 }
    /// The camera alone, where the strip runs along a side: how far in from that side it reaches, and how far down from the
    /// top (0 where it is at the bottom).
    var camera: CGSize?

    init(right: Bool, wide: CGFloat, high: CGFloat, low: CGFloat = 0) { (self.right, self.wide, self.high, self.low) = (right, wide, high, low) }

    @MainActor init?(_ view: UIView) {
        guard #available(iOS 27.1, *) else { return nil }
        let edge = view.traitCollection.verticalBarEdge
        guard edge != .unspecified else {
            guard let corner = Self.corner(view) else { return nil }
            self = corner
            return
        }
        // The side is the hardware's: the system says it as leading or trailing.
        right = (edge == .trailing) == (view.effectiveUserInterfaceLayoutDirection == .leftToRight)
        wide = right ? view.safeAreaInsets.right : view.safeAreaInsets.left
        guard wide > 0 else { return nil }
        // Where a bar on that side would begin and end: clear of the camera and the clock, by iOS's own reckoning.
        let bar = view.edgeInsets(for: .bar(onEdge: right ? .right : .left, extent: wide)), safe = view.safeAreaInsets
        high = max(0, bar.top)
        low = bar.bottom > safe.bottom ? bar.bottom : 0
        // Each side's own (a closed one is square at its hinge). A corner asks as much downwards as sideways.
        let round = view.edgeInsets(for: .safeArea(cornerAdaptation: .horizontal))
        corners = .init(left: max(0, round.left - safe.left), right: max(0, round.right - safe.right))
        camera = Self.camera(among: view.reservedRegions(kind: .occlusion).map(\.frame), in: view.bounds, right: right)
    }

    /// Of what iOS says covers the screen, the camera is the one that stands clear of every edge.
    static func camera(among covers: [CGRect], in bounds: CGRect, right: Bool) -> CGSize? {
        guard let hole = covers.first(where: { $0.minX > bounds.minX && $0.maxX < bounds.maxX && $0.minY > bounds.minY && $0.maxY < bounds.maxY })
        else { return nil }
        return .init(width: right ? bounds.maxX - hole.minX : hole.maxX - bounds.minX, height: hole.midY < bounds.midY ? hole.maxY - bounds.minY : 0)
    }

    /// The tablet's layout on a phone, with the clock and the battery in the corner at the top right: iOS keeps the whole
    /// top free for them, and says itself how little of it they cover.
    @available(iOS 27.1, *)
    @MainActor private static func corner(_ view: UIView) -> SideStrip? {
        guard FireLayout.device == .phone, let window = view.window, Room(window).layout == .pad, window.safeAreaInsets.top > 0 else { return nil }
        let signs = window.reservedRegions(kind: .occlusion).map(\.frame).first {
            $0.minY <= 0 && $0.maxX >= window.bounds.maxX && $0.width < window.bounds.width / 2
        }
        guard let signs else { return nil }
        var corner = SideStrip(right: true, wide: signs.width, high: signs.maxY)
        // The safe area is clear of the round corners by itself here; what stands above it keeps out of them as a square
        // does that touches the round.
        let round = (PadEdges.cornerRadius(of: window) * (1 - 0.5.squareRoot())).rounded()
        (corner.top, corner.corners) = (true, .init(left: round, right: round))
        return corner
    }
}

/// The page in a box whose bottom follows the docked keyboard: the page shrinks above it, so the composer stays in
/// view. The keyboard layout guide doesn't follow a floating keyboard (followsUndockedKeyboard is false), so the page
/// keeps its full height under that small patch. With no keyboard the page reaches the bottom edge, under the home
/// indicator (usesBottomSafeArea false).
///
/// In the phone's layout, typing a message moves as one: a web page resized on every frame of the keyboard's way redraws a few
/// frames behind it. So for the message box the page keeps its full height while the keyboard moves, is told where the
/// keyboard is going (`fire:typing`), slides its own message box and chat there, and takes its new height once it is
/// still (packages/side-pane/src/typing-motion.ts). The page asks for this; one that never does, and every other field,
/// is resized as above.
///
/// The layout can change with a message half written (a folding phone is opened, a window made narrow). The bridge, its box,
/// the words in it and the keyboard stay as they are; only what holds the box in place is another.
final class PageBox: UIView, WKScriptMessageHandler, UIScrollViewDelegate {
    private static let name = "fireTyping"
    private let page: WKWebView
    private var follow: NSLayoutConstraint!
    private var hold: NSLayoutConstraint!
    /// The page moves itself with the keyboard.
    private var leads = false
    private(set) var moving = false
    private var late: Task<Void, Never>?
    /// The app's own message box, when the page asks for it (BoxBridge.swift).
    private(set) var bridge: BoxBridge?
    /// What holds the box in the phone's layout, and in the tablet's; `foot` is how far over the page's foot.
    private var phoneHolds: (foot: NSLayoutConstraint, all: [NSLayoutConstraint])!
    private var padHolds: (foot: NSLayoutConstraint, left: NSLayoutConstraint, width: NSLayoutConstraint, all: [NSLayoutConstraint])!
    /// In the tablet's layout, where the box's pane is, and how wide.
    private var place: BoxBridge.Place?
    private var laidWidth: CGFloat = 0
    /// Which layout Fire has now.
    private(set) var layout: FireLayout
    /// It is another.
    var onLayout: (FireLayout) -> Void = { _ in }
    private var room: Room?
    /// The page has the whole screen, its top too: in the phone's layout, and where only a corner of the top is the system's.
    private(set) var whole = true { didSet { if whole != oldValue { onWhole(whole) } } }
    var onWhole: (Bool) -> Void = { _ in }
    private func fills() { whole = layout == .phone || (follows != false && room?.strip?.top == true) }
    /// The window has another size, or is on another screen.
    var onRoom: () -> Void = {}
    /// The page chooses the layout. One from before it could says nothing of rooms.
    private var follows: Bool?
    private var looking = false

    init(page: WKWebView, room: Room? = nil) {
        self.page = page
        layout = (room ?? Room.scene)?.layout ?? .device
        super.init(frame: .zero)
        keyboardLayoutGuide.usesBottomSafeArea = false
        keyboardLayoutGuide.followsUndockedKeyboard = false
        page.translatesAutoresizingMaskIntoConstraints = false
        addSubview(page)
        follow = page.bottomAnchor.constraint(equalTo: keyboardLayoutGuide.topAnchor)
        hold = page.bottomAnchor.constraint(equalTo: bottomAnchor)
        NSLayoutConstraint.activate([
            page.topAnchor.constraint(equalTo: topAnchor),
            page.leadingAnchor.constraint(equalTo: leadingAnchor),
            page.trailingAnchor.constraint(equalTo: trailingAnchor),
            follow,
        ])
        leadable(true)
        page.scrollView.delegate = self
        addBox()
        fills()
        registerForTraitChanges([UITraitVerticalSizeClass.self]) { (box: PageBox, _) in box.lookSoon() }
        if #available(iOS 27.1, *) {
            registerForTraitChanges(UITraitCollection.systemTraitsAffectingVerticalBarEdge) { (box: PageBox, _) in box.lookSoon() }
        }
        for name in [UIResponder.keyboardWillShowNotification, UIResponder.keyboardWillHideNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(keyboard), name: name, object: nil)
        }
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.frameInfo.isMainFrame, let word = message.body as? String { said(word) }
    }

    /// The app has the keyboard's word (`fireTyping`).
    private var hears = false
    /// The page finds the keyboard's word only where the app has it. An iPad's never did, for a page from before the rooms.
    private func leadable(_ on: Bool) {
        guard on != hears else { return }
        hears = on
        let controller = page.configuration.userContentController
        if on { controller.add(Weak(self), name: Self.name) } else { controller.removeScriptMessageHandler(forName: Self.name) }
    }

    /// "lead": the page moves its message box itself. "follow": another field was picked. "still": the page's movement is over.
    /// Only in the phone's layout: in the tablet's the page is resized over the keyboard, for every field.
    func said(_ word: String) {
        guard layout == .phone else { return }
        switch word {
        case "lead": leads = true
        case "follow": leads = false; still()
        case "still": still()
        default: break
        }
    }

    // MARK: Which layout

    override func didMoveToWindow() {
        super.didMoveToWindow()
        lookSoon()
    }

    /// Once the turn or the fold is whole: the window's size and what iOS calls it come one after the other.
    private func lookSoon() {
        guard !looking else { return }
        looking = true
        DispatchQueue.main.async { [weak self] in
            self?.looking = false
            self?.look()
        }
    }

    func look() {
        guard let window, !window.bounds.isEmpty else { return }
        var now = Room(window)
        now.strip = SideStrip(self)
        guard now != room else { return }
        room = now
        besideSigns()
        fills()
        onRoom()
        switch follows {
        case true?: bridge?.say(now.word)  // the page answers with its layout
        case false?: break
        case nil: take(now.layout)
        }
    }

    /// The page begins: does it choose the layout? Then it hears first how much room there is.
    private func begins(_ rooms: Bool) {
        follows = rooms
        besideSigns()
        fills()
        guard rooms else {
            if FireLayout.device == .pad { leadable(false) }
            return take(.device)
        }
        look()
        if let room { bridge?.say(room.word) }
    }

    func take(_ next: FireLayout) {
        guard next != layout else { return }
        layout = next
        let types = bridge?.dock.types ?? false
        UIView.performWithoutAnimation {
            NSLayoutConstraint.deactivate(next == .pad ? phoneHolds.all : padHolds.all)
            // Until the page has said where the box stands now: over the whole width, as far over the foot as it was.
            place = nil
            if next == .pad {
                (padHolds.left.constant, padHolds.width.constant) = (0, bounds.width)
                padHolds.foot.constant = keyboardUp ? 0 : phoneHolds.foot.constant
            } else {
                phoneHolds.foot.constant = padHolds.foot.constant
            }
            NSLayoutConstraint.activate(next == .pad ? padHolds.all : phoneHolds.all)
            leads = false
            still()
        }
        bridge?.pad = next == .pad
        leads = types && next == .phone
        fills()
        onLayout(next)
    }

    /// The box stands over the page's foot where the page says, and on the keyboard while that is up. In the tablet's layout
    /// it stands in a pane, this far over the foot of the page, which itself ends at the keyboard; the page is told nothing
    /// of the keyboard's way there: it is resized, as for every other field.
    private func addBox() {
        let bridge = BoxBridge(page: page, pad: layout == .pad)
        let dock = bridge.dock
        dock.translatesAutoresizingMaskIntoConstraints = false
        addSubview(dock)
        let foot = dock.bottomAnchor.constraint(equalTo: bottomAnchor)
        foot.priority = .defaultHigh
        phoneHolds = (foot, [
            foot,
            dock.bottomAnchor.constraint(lessThanOrEqualTo: keyboardLayoutGuide.topAnchor),
            dock.leadingAnchor.constraint(equalTo: leadingAnchor),
            dock.trailingAnchor.constraint(equalTo: trailingAnchor),
        ])
        let padFoot = dock.bottomAnchor.constraint(equalTo: page.bottomAnchor)
        let left = dock.leadingAnchor.constraint(equalTo: leadingAnchor), width = dock.widthAnchor.constraint(equalToConstant: 0)
        padHolds = (padFoot, left, width, [padFoot, left, width])
        NSLayoutConstraint.activate(layout == .pad ? padHolds.all : phoneHolds.all)
        bridge.stands = { [weak self] in self?.stand($0) }
        bridge.types = { [weak self] in if $0 { self?.said("lead") } }
        bridge.keyboard = { [weak self] in self?.keyboardUp ?? false }
        bridge.begins = { [weak self] in self?.begins($0) }
        bridge.layout = { [weak self] in if self?.follows == true { self?.take($0) } }
        self.bridge = bridge
    }

    // MARK: The box in a pane

    /// The docked keyboard, as the page sees it too (keyboard.ts, KEYBOARD_MIN): not a floating one, nor a real one's bar.
    private var keyboardUp: Bool { bounds.height - keyboardLayoutGuide.layoutFrame.minY >= 150 }

    private func stand(_ next: BoxBridge.Place?) {
        guard layout == .pad else {
            phoneHolds.foot.constant = -(next?.foot ?? 0)
            return
        }
        guard let next, next != place else { return }
        place = next
        padHolds.left.constant = next.left
        padHolds.width.constant = next.width ?? bounds.width
        rest(keyboardUp)
    }

    private func rest(_ typing: Bool) {
        guard let place else { return }
        padHolds.foot.constant = -(typing ? place.typing : place.foot)
    }

    /// The page's usage line steps away for the keyboard: the box goes to its other place in the keyboard's own movement.
    private func padKeyboard(_ note: Notification) {
        guard place != nil, let window, let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        let top = convert(window.convert(end, from: window.screen.coordinateSpace), from: window)
        let docked = note.name == UIResponder.keyboardWillShowNotification && top.maxY >= bounds.height - 1 && bounds.height - top.minY >= 150
        // Out of sight, under a window of the page's, it goes too: a keyboard that left meanwhile left the box too low.
        guard bridge?.dock.isHidden == false else { return rest(docked) }
        bridge?.keyboardMoves(docked)
        let seconds = note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0
        let curve = note.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt ?? 7
        UIView.animate(withDuration: seconds, delay: 0, options: [.init(rawValue: curve << 16), .beginFromCurrentState]) {
            self.rest(docked)
            self.layoutIfNeeded()
        }
    }

    /// The tablet was turned, or its window made another size: until the page has said where the pane is now, the box is in
    /// the same part of it.
    override func layoutSubviews() {
        if layout == .pad, bounds.width != laidWidth, laidWidth > 0, let place, let width = place.width {
            let part = bounds.width / laidWidth
            (padHolds.left.constant, padHolds.width.constant) = (place.left * part, width * part)
            self.place = .init(foot: place.foot, typing: place.typing, left: place.left * part, width: width * part)
        }
        laidWidth = bounds.width
        super.layoutSubviews()
        besideSigns()
        // Read here, and not only in look(): iOS lays a view out again for signs that move later only if its layout read them.
        if #available(iOS 27.1, *) { _ = window?.reservedRegions(kind: .occlusion) }
        lookSoon()
    }

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        lookSoon()
    }

    /// The box has the whole width beside the signs, and never comes under them: it grows no higher than they leave it, and
    /// beside a camera at the bottom it ends before that. A page from before the rooms keeps that whole side free, and so
    /// does the box over it.
    private func besideSigns() {
        guard let dock = bridge?.dock else { return }
        guard follows == true, let strip = room?.strip, !strip.top, strip.right ? dock.frame.maxX > bounds.width - strip.wide : dock.frame.minX < strip.wide else {
            return dock.beside = nil
        }
        dock.beside = .init(strip: strip, room: dock.frame.maxY - strip.high, over: strip.low == 0 || dock.frame.maxY <= bounds.height - strip.low)
    }

    /// A page that loads starts over.
    func reset() {
        bridge?.pageWent()
        follows = nil
        besideSigns()
        leadable(true)
        leads = false
        still()
    }

    @objc private func keyboard(_ note: Notification) {
        guard layout == .phone else { return padKeyboard(note) }
        colour()
        guard leads, let window, let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        let shows = note.name == UIResponder.keyboardWillShowNotification
        let there = convert(window.convert(end, from: window.screen.coordinateSpace), from: window), top = there.minY
        // An iPad's floating one covers a patch: the page keeps its height under it.
        guard !shows || there.isEmpty || there.maxY >= bounds.height - 1 else { return }
        let height = shows ? max(0, bounds.height - top) : 0
        let seconds = note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0
        moving = true
        stand(on: hold)
        page.evaluateJavaScript(
            """
            dispatchEvent(new CustomEvent('fire:typing', { detail: { keyboard: \(height), full: \(bounds.height), \
            duration: \(seconds * 1000), at: \(Date().timeIntervalSince1970 * 1000) } }))
            """)
        // A page that doesn't answer is resized all the same.
        late?.cancel()
        late = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64((seconds + 1) * 1_000_000_000))
            if !Task.isCancelled { self?.still() }
        }
    }

    /// The keyboard's corners are round and its glass lets light through: what shows there is the page's own ground.
    private func colour() {
        page.evaluateJavaScript("getComputedStyle(document.body).backgroundColor") { [weak self] said, _ in
            if let text = said as? String, let ground = PadEdges.color(text) { self?.backgroundColor = ground }
        }
    }

    private func still() {
        moving = false
        late?.cancel()
        stand(on: follow)
    }

    private func stand(on constraint: NSLayoutConstraint) {
        guard !constraint.isActive else { return }
        UIView.performWithoutAnimation {
            (constraint === follow ? hold : follow)?.isActive = false
            constraint.isActive = true
            layoutIfNeeded()
        }
    }

    /// Beside a folding phone's signs Fire goes on to the edge (SideStrip), and so does what shows how far a chat is scrolled.
    /// iOS moves that in by the safe area, into the words: not here, for what the finger is about to scroll.
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        if follows == true, room?.strip != nil {
            for view in sequence(first: hit, next: { $0?.superview }) {
                (view as? UIScrollView)?.automaticallyAdjustsScrollIndicatorInsets = false
            }
        }
        return hit
    }

    /// The page fills its view and never scrolls as a whole; WebKit would push it up to a field the keyboard covers.
    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if moving, scrollView.contentOffset != .zero { scrollView.contentOffset = .zero }
    }

    /// The controller keeps its handlers; this one lets the box go.
    private final class Weak: NSObject, WKScriptMessageHandler {
        weak var box: PageBox?
        init(_ box: PageBox) { self.box = box }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            box?.userContentController(controller, didReceive: message)
        }
    }
}
