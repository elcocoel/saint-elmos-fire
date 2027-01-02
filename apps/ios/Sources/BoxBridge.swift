import os
import UIKit
import WebKit

/// The bridge between Fire's page and the app's own message box on the iPhone and iPad (a test, chosen in Settings there).
///
/// The page keeps the draft, the chat it belongs to, the voice and the sending; the box edits that draft and presses the
/// page's own buttons. packages/composer-voice/src/native-box/app-box.ts is the page's end and says who says what: a
/// page that never asks, or speaks another version, keeps its own message box and this stays out of sight.
enum BoxWord {
    static let version = 1

    /// What the page may say. Anything else is not read.
    enum Page: String {
        case hello, layout, show, open, words, away, hide, place, look, state, level, covered, blur, keys, stay, removed
    }

    /// What the dock of the page shows (native-box/dock-state.ts).
    struct State: Decodable, Equatable {
        struct Send: Decodable, Equatable { var on: Bool; var name: String; var state: String }
        struct Stop: Decodable, Equatable { var on: Bool; var name: String; var text: String }
        struct Orb: Decodable, Equatable { var mode: String; var state: String; var name: String; var on: Bool; var slash: Bool; var transcribing: Bool }
        struct Mode: Decodable, Equatable { var id: String; var name: String; var chosen: Bool; var on: Bool }
        struct Model: Decodable, Equatable { var text: String; var short: String; var more: String; var name: String }
        struct Voice: Decodable, Equatable { var code: String; var text: String; var name: String }
        /// One button of the voice bay's left column (the speaker, the gear, Voice ID).
        struct Aside: Decodable, Equatable { var name: String; var on: Bool; var pressed: Bool }
        struct Asides: Decodable, Equatable { var speaker: Aside?; var settings: Aside?; var id: Aside? }
        struct Permission: Decodable, Equatable {
            struct Choice: Decodable, Equatable { var id: String; var name: String; var mode: String; var chosen: Bool; var on: Bool }
            var name: String; var mode: String; var choices: [Choice]
        }
        struct Context: Decodable, Equatable { var part: CGFloat; var critical: Bool; var name: String }
        var hint = ""
        var send = Send(on: false, name: "", state: "")
        var plus = false
        var files = false
        var orb = Orb(mode: "conversation", state: "unsupported", name: "", on: false, slash: false, transcribing: false)
        var modes: [Mode] = []
        var stop: Stop?
        var model: Model?
        var voice: Voice?
        var quiet = false
        var aside: Asides?
        var permission: Permission?
        var context: Context?

        init() {}

        init?(body: [String: Any]) {
            guard let data = try? JSONSerialization.data(withJSONObject: body),
                  let said = try? JSONDecoder().decode(State.self, from: data) else { return nil }
            self = said
        }
    }
}

/// The words of the message in the box, and which chat they are for.
struct BoxWords {
    struct Doc: Equatable { var id: Int; var chat: String }

    private(set) var doc: Doc?
    private(set) var link = WordsLink(text: "")
    /// The chat in front is changing. Until the next one is here the field shows the last one's words, and a letter is
    /// still that chat's: the page puts it in its draft.
    private(set) var away = false
    /// Send was pressed, and nothing has come back about it.
    private var sent = false
    /// The words of a page that went (its process ended, a new version loaded), for the page that comes.
    private var carry: (chat: String, text: String, sent: Bool)?

    var text: String { link.text }
    var takes: Bool { doc != nil && !away }

    /// The page opens a chat's words. Returns the words to put back over them, from the page before, and what else to say.
    mutating func open(_ next: Doc, text: String) -> (again: String?, say: [String: Any]?) {
        doc = next
        link = WordsLink(text: text)
        away = false
        sent = false
        guard let held = carry, !held.text.isEmpty else { return (nil, nil) }
        carry = nil
        if held.chat != next.chat {
            return (nil, ["word": "keep", "chat": held.chat, "text": held.text, "sent": held.sent])
        }
        // A message that went leaves the box empty: it must never come back.
        return (held.text == text || (held.sent && text.isEmpty) ? nil : held.text, nil)
    }

    /// The field became this.
    mutating func became(_ now: String, caret: NSRange) -> [String: Any]? {
        guard let doc, now != link.text else { return nil }
        let end = caret.location + caret.length
        guard let news = try? link.made(.between(link.text, now, caret: end)) else { return nil }
        sent = false
        return say(doc, news, caret)
    }

    /// Where the caret stands, when the words haven't changed.
    func stands(_ caret: NSRange) -> [String: Any]? {
        guard let doc else { return nil }
        let seen = link.seen
        return ["word": "caret", "doc": doc.id, "n": seen.n, "seen": seen.seen, "caret": [caret.location, caret.location + caret.length]]
    }

    /// News from the page: the change to make in the field, and whether the page's caret is the one to take.
    mutating func heard(_ id: Int, _ news: WordsLink.News) throws -> (change: TextChange, caretIsTheirs: Bool)? {
        guard id == doc?.id, let change = try link.heard(news) else { return nil }
        sent = false
        return (change, link.settled)
    }

    mutating func leaves() { away = true }

    mutating func sends() -> [String: Any]? {
        guard let doc, !away else { return nil }
        sent = true
        return ["word": "send", "doc": doc.id]
    }

    /// The page's own box is back, with the draft.
    mutating func ends() {
        doc = nil
        carry = nil
        away = false
    }

    /// The page went.
    mutating func pageWent() {
        if let doc { carry = (doc.chat, link.text, sent) }
        doc = nil
        away = false
    }

    private func say(_ doc: Doc, _ news: WordsLink.News, _ caret: NSRange) -> [String: Any] {
        ["word": "words", "doc": doc.id, "n": news.n, "seen": news.seen, "change": news.change?.json ?? NSNull(),
         "caret": [caret.location, caret.location + caret.length]]
    }
}

/// The way out of a box that stops the app. While it comes up there is a note on the phone, gone once the app has kept
/// running with it, and gone with the screen when that is thrown away first: the next one is the same run of the app. A
/// start that finds the note leaves today's box in place, that once.
///
/// For as long as the box is in sight a thread of its own sees that the app still answers (BoxWatch). If it doesn't, the
/// note goes up again and the app is ended: iOS keeps a report of where it stood, and the next start has today's box.
@MainActor
final class BoxTrial {
    private nonisolated static let note = "box.coming-up"
    private let store: UserDefaults, seconds: Double
    /// The last start ended with the box coming up and the app no longer answering.
    let failed: Bool
    private var up = false
    private var clear: DispatchWorkItem?
    private lazy var watch: BoxWatch = {
        nonisolated(unsafe) let store = store  // UserDefaults may be used from any thread
        return BoxWatch(late: { [weak self] in
            store.set(true, forKey: Self.note)
            store.synchronize()
            DispatchQueue.main.async { self?.answered() }
        }, stuck: { abort() })
    }()

    init(store: UserDefaults = .standard, seconds: Double = 4) {
        (self.store, self.seconds) = (store, seconds)
        failed = store.bool(forKey: Self.note)
        if failed { store.removeObject(forKey: Self.note) }
        // The app is put away: an app that hears of it was running, however soon it was.
        NotificationCenter.default.addObserver(self, selector: #selector(ran), name: UIApplication.willResignActiveNotification, object: nil)
    }

    /// The screen was thrown away with the box in sight (Forget, say): an app that gets here was running.
    deinit { if up { store.removeObject(forKey: Self.note) } }

    /// The box is in sight, or no longer.
    func box(_ on: Bool) {
        guard on != up else { return }
        up = on
        watch.box(on)
        guard on else { return ran() }
        store.set(true, forKey: Self.note)
        store.synchronize()  // an app that stops now has nobody to write it later
        let next = DispatchWorkItem { [weak self] in self?.ran() }
        clear = next
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: next)
        #if targetEnvironment(simulator)
        // Only to try it: an app that stops answering, later than the note's own seconds.
        if ProcessInfo.processInfo.arguments.contains("-stuck") {
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds + 4) { while true { sleep(1) } }
        }
        #endif
    }

    /// It was only slow.
    private func answered() { if clear == nil { store.removeObject(forKey: Self.note) } }

    @objc private func ran() {
        guard let clear else { return }
        clear.cancel()
        self.clear = nil
        store.removeObject(forKey: Self.note)
    }
}

/// Asks the main thread for a sign of life once a second, from a thread of its own, while the box is in sight and the app
/// in front. It counts its own turns, not the clock: an app iOS has put to sleep is not one that is stuck.
final class BoxWatch: @unchecked Sendable {
    private struct Now { var run = 0, on = false, front = true, asked = false, missed = 0 }
    private enum Turn { case ask, wait, late, stuck, over }
    private let now = OSAllocatedUnfairLock(initialState: Now())
    private let every: Double, most: Int, traced: @Sendable () -> Bool, late: @Sendable () -> Void, stuck: @Sendable () -> Void

    /// `late` after two turns without an answer, `stuck` after `most`; both on the watch's own thread.
    init(every: Double = 1, most: Int = 5, traced: @escaping @Sendable () -> Bool = BoxWatch.debugged, late: @escaping @Sendable () -> Void, stuck: @escaping @Sendable () -> Void) {
        (self.every, self.most, self.traced, self.late, self.stuck) = (every, most, traced, late, stuck)
        let center = NotificationCenter.default
        for (name, front) in [(UIApplication.willResignActiveNotification, false), (UIApplication.didEnterBackgroundNotification, false), (UIApplication.didBecomeActiveNotification, true)] {
            center.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in self?.now.withLock { ($0.front, $0.missed) = (front, 0) } }
        }
    }

    @MainActor func box(_ on: Bool) {
        let front = UIApplication.shared.applicationState == .active
        let run = now.withLock { now in
            now = Now(run: now.run + 1, on: on, front: front)
            return now.run
        }
        guard on else { return }
        let thread = Thread { [weak self, every] in
            repeat { Thread.sleep(forTimeInterval: every) } while self?.turn(run) == true
        }
        thread.name = "Fire.box-watch"
        thread.qualityOfService = .userInitiated
        thread.start()
    }

    private func turn(_ run: Int) -> Bool {
        let turn = now.withLock { now -> Turn in
            guard now.run == run, now.on else { return .over }
            guard now.front else { return .wait }
            guard now.asked else { now.asked = true; return .ask }
            now.missed += 1
            return now.missed >= most ? .stuck : now.missed == 2 ? .late : .wait
        }
        switch turn {
        case .over: return false
        case .wait: return true
        case .ask:
            DispatchQueue.main.async { [weak self] in
                self?.now.withLock { if $0.run == run { ($0.asked, $0.missed) = (false, 0) } }
            }
            return true
        case .late:
            if !traced() { late() }
            return true
        case .stuck:
            if traced() { now.withLock { $0.missed = 0 }; return true }
            stuck()
            return false
        }
    }

    /// A debugger stops the main thread too.
    static let debugged: @Sendable () -> Bool = {
        var info = kinfo_proc(), size = MemoryLayout<kinfo_proc>.stride, name = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        return sysctl(&name, 4, &info, &size, nil, 0) == 0 && info.kp_proc.p_flag & P_TRACED != 0
    }
}

/// Reads the page's words, if it is the paired computer's own page, and says the box's.
@MainActor
final class BoxBridge: NSObject, WKScriptMessageHandler {
    static let name = "fireBox"
    private weak var page: WKWebView?
    let dock: BoxDock
    private var words = BoxWords()
    /// Whether this is the paired computer's page (FireLink).
    var ours: (WKSecurityOrigin) -> Bool = { _ in false }
    /// The computer ended the page's line: it took this phone off its list, the page says.
    var removed: () -> Void = {}
    /// The box has the keyboard, or lets it go.
    var types: (Bool) -> Void = { _ in }
    /// Where the box stands. Nil: it doesn't.
    var stands: (Place?) -> Void = { _ in }
    struct Place: Equatable {
        /// How far over the page's foot, and how far while the on-screen keyboard is up.
        var foot: CGFloat, typing: CGFloat = 0
        /// The pane's, in the tablet's layout.
        var left: CGFloat = 0, width: CGFloat?
    }
    /// In the tablet's layout the box stands in a pane. It can change with the box in sight (PageBox.take).
    var pad: Bool {
        didSet {
            guard pad != oldValue else { return }
            if !pad { dock.pane = nil }
            guard dock.types else { return }
            up = keyboard()
            sayTyping(true)
        }
    }
    /// The page begins; whether it chooses the layout by the room it is told.
    var begins: (Bool) -> Void = { _ in }
    /// The page chose this one.
    var layout: (FireLayout) -> Void = { _ in }
    private(set) var keys: BoxKeys?
    /// What took the box out of sight took a real keyboard from it: it has it again when it is back.
    private var resumes = false
    private var up = false
    /// The on-screen keyboard is up.
    var keyboard: () -> Bool = { false }
    /// The page asked for the box and hasn't put it away.
    private var wanted = false
    private var told: CGFloat = 0
    let trial = BoxTrial()

    init(page: WKWebView, pad: Bool = false) {
        self.page = page
        self.pad = pad
        dock = BoxDock()
        super.init()
        page.configuration.userContentController.add(Weak(self), name: Self.name)
        dock.bridge = self
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, ours(message.frameInfo.securityOrigin),
              let body = message.body as? [String: Any] else { return }
        heard(body)
    }

    func heard(_ body: [String: Any]) {
        guard let word = (body["word"] as? String).flatMap(BoxWord.Page.init) else { return }
        switch word {
        case .hello:
            begins(body["rooms"] as? Bool == true)
            guard !trial.failed, let answer = answer(body) else { return }  // unanswered, the page keeps its own box
            say(answer)
        case .layout: if let next = (body["layout"] as? String).flatMap(FireLayout.init) { layout(next) }
        case .show:
            wanted = true
            told = dock.wantedHeight(width: page?.bounds.width ?? 0)
            ready()
        case .open:
            guard wanted, let id = body["doc"] as? Int, let chat = body["chat"] as? String,
                  let text = body["text"] as? String else { return }
            let (again, also) = words.open(.init(id: id, chat: chat), text: text)
            dock.write(text, caret: range(body, "caret"), takes: true)
            dock.lighten(range(body, "tail"))
            if let also { say(also) }
            if let again {
                dock.write(again, caret: NSRange(location: again.utf16.count, length: 0), takes: true)
                changed()
            }
        case .words:
            guard let id = body["doc"] as? Int, let n = body["n"] as? Int, let seen = body["seen"] as? Int else { return }
            let raw = body["change"]
            let change = TextChange(json: raw)
            guard change != nil || raw == nil || raw is NSNull else { return }
            dock.whenFree { [weak self] in 
                guard let self else { return }
                take(id, .init(n: n, seen: seen, change: change), caret: range(body, "caret"), tail: range(body, "tail"))
            }
        case .away:
            dock.settle()
            words.leaves()
        case .hide: hide()
        case .place:
            guard wanted, let foot = body["foot"] as? Double, foot >= 0, foot < 2000 else { return }
            if pad {
                let ok = { (name: String) in (body[name] as? Double).flatMap { (0..<4000).contains($0) ? CGFloat($0) : nil } }
                guard let typing = ok("typing"), let left = ok("left"), let width = ok("width"), let words = ok("words"), width > 0 else { return }
                stands(.init(foot: foot, typing: typing, left: left, width: width))
                dock.pane = (width, words)
            } else {
                stands(.init(foot: foot))
            }
            dock.show(true)
        case .look: dock.look = BoxLook(body: body) ?? dock.look
        case .state: if let state = BoxWord.State(body: body) { dock.state = state }
        case .level:
            guard let points = body["wave"] as? [Double], points.count <= 400, let part = body["part"] as? Double,
                  (points + [part]).allSatisfy({ (0...FireLook.Wave.height).contains($0) }) else { return }
            // A Fire from before these says none of them.
            let of = { (name: String) in CGFloat((body[name] as? Double).flatMap { (0...2).contains($0) ? $0 : nil } ?? 1) }
            dock.heard = .init(points: points.map { CGFloat($0) }, part: min(1, part), long: of("long"), shade: min(1, of("shade")),
                               ink: (body["ink"] as? String).flatMap { PadEdges.color($0) })
        case .covered:
            dock.covered = body["on"] as? Bool ?? false
            if !dock.covered, resumes {
                resumes = false
                dock.type()
            }
            dock.near = body["near"] as? Bool ?? false
        case .removed: removed()
        case .blur: letGo()
        case .stay: if pad, dock.types { (page as? PageView)?.leavesKeyboard() }
        case .keys: keys = BoxKeys(body: body) ?? keys  // said only where a real keyboard may be
        }
    }

    /// A Fire from before the iPad's box says nothing of panes, and keeps its own there.
    func answer(_ hello: [String: Any]) -> [String: Any]? {
        guard pad else { return ["word": "hello", "v": BoxWord.version] }
        return hello["panes"] as? Bool == true ? ["word": "hello", "v": BoxWord.version, "pad": true] : nil
    }

    /// A place in the page's words. Nil when it says none, as a Fire from before the light end never does.
    private func range(_ body: [String: Any], _ name: String) -> NSRange? {
        guard let at = body[name] as? [Int], at.count == 2, at[0] >= 0, at[1] >= at[0] else { return nil }
        return NSRange(location: at[0], length: at[1] - at[0])
    }

    private func take(_ id: Int, _ news: WordsLink.News, caret: NSRange?, tail: NSRange?) {
        do {
            if let (change, theirs) = try words.heard(id, news) {
                dock.change(change, to: words.text, caret: theirs ? caret : nil)
            }
            guard id == words.doc?.id else { return }
            dock.lighten(tail.map { words.link.placed($0) })  // in the same frame as the words
        } catch {
            // The two ends no longer agree: begin again from the page, over which these words are put back.
            words.pageWent()
            say(["word": "again"])
        }
    }

    /// The page that comes starts over; the words wait for it.
    func pageWent() {
        dock.settle()
        words.pageWent()
        away()
    }

    private func hide() {
        dock.settle()
        words.ends()
        away()
    }

    /// The box is out of sight with the keyboard still its own. `back`: something of the page's lies over it, for now.
    func covers(_ back: Bool) {
        resumes = (pad || keys != nil) && back && !keyboard()
        letGo()
    }

    /// The keyboard leaves the box. Where a real one may be, the page has it then: Fire's shortcuts go on, and its other fields type.
    private func letGo() {
        guard dock.types else { return }
        (page as? PageView)?.takesKeyboard()
        dock.letGo()
        if pad || keys != nil { page?.becomeFirstResponder() }
    }

    private func away() {
        wanted = false
        resumes = false
        keys = nil
        letGo()
        dock.takes = false
        dock.show(false)
        dock.covered = false
        dock.near = false
        stands(nil)
    }

    // MARK: What the box says

    func changed() { if let word = words.became(dock.text, caret: dock.caret) { say(word) } }
    func caretMoved() { if words.takes, dock.text == words.text, let word = words.stands(dock.caret) { say(word) } }

    func send() {
        dock.settle()
        if let word = words.sends() { say(word) }
    }

    func enter(shift: Bool = false) {
        guard let doc = words.doc else { return }
        dock.settle()
        say(shift ? ["word": "return", "doc": doc.id, "shift": true] : ["word": "return", "doc": doc.id])
    }

    func key(_ key: BoxKeys.Key) {
        guard let doc = words.doc else { return }
        dock.settle()  // a shortcut that sends, sends all that is typed
        say(["word": "key", "doc": doc.id, "code": key.code, "key": key.name, "meta": key.flags.contains(.command), "ctrl": key.flags.contains(.control),
             "alt": key.flags.contains(.alternate), "shift": key.flags.contains(.shift)])
    }

    func paste(_ text: String) { if let doc = words.doc { dock.settle(); say(["word": "paste", "doc": doc.id, "text": text]) } }
    func orb() { say(["word": "orb"]) }
    func hold(_ now: String) { say(["word": "hold", "now": now]) }
    func mode(_ id: String) { say(["word": "mode", "mode": id]) }
    /// Nil: its choices are being opened.
    func permission(_ id: String?) { say(id.map { ["word": "permission", "id": $0] } ?? ["word": "permission"]) }
    func press(_ what: String) { say(["word": "press", "what": what]) }
    func touched() { say(["word": "touch"]) }

    func typing(_ on: Bool) {
        types(on)
        up = keyboard()
        sayTyping(on)
    }

    private func sayTyping(_ on: Bool) { say(pad ? ["word": "typing", "on": on, "up": up] : ["word": "typing", "on": on]) }

    /// The on-screen keyboard comes or goes while the box has it: the page makes room for it, or takes it back.
    func keyboardMoves(_ up: Bool) {
        guard pad, dock.types, up != self.up else { return }
        self.up = up
        say(["word": "typing", "on": true, "up": up])
    }

    func height(_ now: CGFloat) {
        guard wanted, now != told else { return }
        told = now
        ready()
    }

    /// `under`: the chat runs on under the box, and shows through its glass.
    private func ready() { say(["word": "ready", "height": told, "under": true]) }

    /// A picked file, in parts, for the chat it was picked in.
    func attach(_ file: URL, name: String, type: String, chat: String?) async {
        guard let chat, let reader = try? FileHandle(forReadingFrom: file) else { return }
        defer { try? reader.close() }
        let id = UUID().uuidString
        let part = 3 * 256 * 1024  // a multiple of three, so each part is base64 of its own
        var bytes = (try? reader.read(upToCount: part)) ?? Data()
        while true {
            let next = (try? reader.read(upToCount: part)) ?? Data()
            let word: [String: Any] = ["word": "file", "id": id, "chat": chat, "name": name, "type": type,
                                       "part": bytes.base64EncodedString(), "last": next.isEmpty]
            guard let script = Self.script(word), (try? await page?.evaluateJavaScript(script)) != nil else { return }
            if next.isEmpty { return }
            bytes = next
        }
    }

    var chat: String? { words.doc?.chat }

    func say(_ word: [String: Any]) {
        guard let script = Self.script(word) else { return }
        page?.evaluateJavaScript(script)
    }

    static func script(_ word: [String: Any]) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: word), let json = String(data: data, encoding: .utf8) else { return nil }
        return "dispatchEvent(new CustomEvent('fire:box', { detail: \(json) })); true"
    }

    /// The controller keeps its handlers; this one lets the bridge go.
    private final class Weak: NSObject, WKScriptMessageHandler {
        weak var bridge: BoxBridge?
        init(_ bridge: BoxBridge) { self.bridge = bridge }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            bridge?.userContentController(controller, didReceive: message)
        }
    }
}
