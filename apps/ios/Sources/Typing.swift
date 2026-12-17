import UIKit
import WebKit

/// Fire's page without the system's bar over the keyboard (its arrows and checkmark step through a web form's fields).
final class PageView: WKWebView {
    override var inputAccessoryView: UIView? { nil }
}

/// The page in a box whose bottom follows the docked keyboard: the page shrinks above it, so the composer stays in
/// view. The keyboard layout guide doesn't follow a floating keyboard (followsUndockedKeyboard is false), so the page
/// keeps its full height under that small patch. With no keyboard the page reaches the bottom edge, under the home
/// indicator (usesBottomSafeArea false).
///
/// On an iPhone, typing a message moves as one: a web page resized on every frame of the keyboard's way redraws a few
/// frames behind it. So for the message box the page keeps its full height while the keyboard moves, is told where the
/// keyboard is going (`fire:typing`), slides its own message box and chat there, and takes its new height once it is
/// still (packages/side-pane/src/typing-motion.ts). The page asks for this; one that never does, and every other field,
/// is resized as above.
final class PageBox: UIView, WKScriptMessageHandler, UIScrollViewDelegate {
    private static let name = "fireTyping"
    private let page: WKWebView
    private var follow: NSLayoutConstraint!
    private var hold: NSLayoutConstraint!
    /// The page moves itself with the keyboard.
    private var leads = false
    private(set) var moving = false
    private var late: Task<Void, Never>?
    /// The iPhone's own message box, when the page asks for it (BoxBridge.swift).
    private(set) var bridge: BoxBridge?
    private var boxFoot: NSLayoutConstraint?

    init(page: WKWebView) {
        self.page = page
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
        guard UIDevice.current.userInterfaceIdiom == .phone else { return }
        page.configuration.userContentController.add(Weak(self), name: Self.name)
        page.scrollView.delegate = self
        addBox()
        for name in [UIResponder.keyboardWillShowNotification, UIResponder.keyboardWillHideNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(keyboard), name: name, object: nil)
        }
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.frameInfo.isMainFrame, let word = message.body as? String { said(word) }
    }

    /// "lead": the page moves its message box itself. "follow": another field was picked. "still": the page's movement is over.
    func said(_ word: String) {
        switch word {
        case "lead": leads = true
        case "follow": leads = false; still()
        case "still": still()
        default: break
        }
    }

    /// The box stands over the page's foot where the page says, and on the keyboard while that is up.
    private func addBox() {
        let bridge = BoxBridge(page: page)
        let dock = bridge.dock
        dock.translatesAutoresizingMaskIntoConstraints = false
        addSubview(dock)
        let foot = dock.bottomAnchor.constraint(equalTo: bottomAnchor)
        foot.priority = .defaultHigh
        NSLayoutConstraint.activate([
            foot,
            dock.bottomAnchor.constraint(lessThanOrEqualTo: keyboardLayoutGuide.topAnchor),
            dock.leadingAnchor.constraint(equalTo: leadingAnchor),
            dock.trailingAnchor.constraint(equalTo: trailingAnchor),
        ])
        boxFoot = foot
        bridge.stands = { [weak self] in self?.boxFoot?.constant = -($0 ?? 0) }
        bridge.types = { [weak self] in if $0 { self?.said("lead") } }
        self.bridge = bridge
    }

    /// A page that loads starts over.
    func reset() {
        bridge?.pageWent()
        leads = false
        still()
    }

    @objc private func keyboard(_ note: Notification) {
        colour()
        guard leads, let window, let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        let shows = note.name == UIResponder.keyboardWillShowNotification
        let top = convert(window.convert(end, from: window.screen.coordinateSpace), from: window).minY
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
