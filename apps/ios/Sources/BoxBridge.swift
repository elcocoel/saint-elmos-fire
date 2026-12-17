import UIKit
import WebKit

/// The bridge between Fire's page and the iPhone's own message box (a test, chosen in the phone's Settings).
///
/// The page keeps the draft, the chat it belongs to, the voice and the sending; the box edits that draft and presses the
/// page's own buttons. packages/composer-voice/src/native-box/app-box.ts is the page's end and says who says what: a
/// page that never asks, or speaks another version, keeps its own message box and this stays out of sight.
enum BoxWord {
    static let version = 1

    /// What the page may say. Anything else is not read.
    enum Page: String {
        case hello, show, open, words, away, hide, place, look, state, level, covered, blur
    }

    /// What the dock of the page shows (native-box/dock-state.ts).
    struct State: Decodable, Equatable {
        struct Send: Decodable, Equatable { var on: Bool; var name: String; var state: String }
        struct Stop: Decodable, Equatable { var on: Bool; var name: String; var text: String }
        struct Orb: Decodable, Equatable { var mode: String; var state: String; var name: String; var on: Bool; var slash: Bool; var transcribing: Bool }
        struct Mode: Decodable, Equatable { var id: String; var name: String; var chosen: Bool; var on: Bool }
        struct Model: Decodable, Equatable { var text: String; var short: String; var more: String; var name: String }
        struct Voice: Decodable, Equatable { var code: String; var text: String; var name: String }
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

/// Reads the page's words, if it is the paired computer's own page, and says the box's.
@MainActor
final class BoxBridge: NSObject, WKScriptMessageHandler {
    static let name = "fireBox"
    private weak var page: WKWebView?
    let dock: BoxDock
    private var words = BoxWords()
    /// Whether this is the paired computer's page (FireLink).
    var ours: (WKSecurityOrigin) -> Bool = { _ in false }
    /// The box has the keyboard, or lets it go.
    var types: (Bool) -> Void = { _ in }
    /// Where the box stands: this far over the page's foot. Nil: it doesn't.
    var stands: (CGFloat?) -> Void = { _ in }
    /// The page asked for the box and hasn't put it away.
    private var wanted = false
    private var told: CGFloat = 0

    init(page: WKWebView) {
        self.page = page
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
            say(["word": "hello", "v": BoxWord.version])
        case .show:
            wanted = true
            told = dock.wantedHeight(width: page?.bounds.width ?? 0)
            ready()
        case .open:
            guard wanted, let id = body["doc"] as? Int, let chat = body["chat"] as? String,
                  let text = body["text"] as? String else { return }
            let (again, also) = words.open(.init(id: id, chat: chat), text: text)
            dock.write(text, caret: caret(body), takes: true)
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
            dock.whenFree { [weak self] in self?.take(id, .init(n: n, seen: seen, change: change), self?.caret(body)) }
        case .away:
            dock.settle()
            words.leaves()
        case .hide: hide()
        case .place:
            guard wanted, let foot = body["foot"] as? Double, foot >= 0, foot < 2000 else { return }
            stands(foot)
            dock.show(true)
        case .look: dock.look = BoxLook(body: body) ?? dock.look
        case .state: if let state = BoxWord.State(body: body) { dock.state = state }
        case .level:
            guard let points = body["wave"] as? [Double], points.count <= 400, let part = body["part"] as? Double,
                  (points + [part]).allSatisfy({ (0...FireLook.Wave.height).contains($0) }) else { return }
            dock.heard = .init(points: points.map { CGFloat($0) }, part: min(1, part))
        case .covered:
            dock.covered = body["on"] as? Bool ?? false
            dock.near = body["near"] as? Bool ?? false
        case .blur: dock.letGo()
        }
    }

    private func caret(_ body: [String: Any]) -> NSRange? {
        guard let at = body["caret"] as? [Int], at.count == 2, at[0] >= 0, at[1] >= at[0] else { return nil }
        return NSRange(location: at[0], length: at[1] - at[0])
    }

    private func take(_ id: Int, _ news: WordsLink.News, _ caret: NSRange?) {
        do {
            guard let (change, theirs) = try words.heard(id, news) else { return }
            dock.change(change, to: words.text, caret: theirs ? caret : nil)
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

    private func away() {
        wanted = false
        dock.letGo()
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

    func enter() { if let doc = words.doc { dock.settle(); say(["word": "return", "doc": doc.id]) } }
    func paste(_ text: String) { if let doc = words.doc { dock.settle(); say(["word": "paste", "doc": doc.id, "text": text]) } }
    func orb() { say(["word": "orb"]) }
    func hold(_ now: String) { say(["word": "hold", "now": now]) }
    func mode(_ id: String) { say(["word": "mode", "mode": id]) }
    func press(_ what: String) { say(["word": "press", "what": what]) }
    func touched() { say(["word": "touch"]) }

    func typing(_ on: Bool) {
        types(on)
        say(["word": "typing", "on": on])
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
