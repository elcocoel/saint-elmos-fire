import XCTest
@testable import Fire

/// The iPhone's own message box (BoxBridge.swift): its words against the page's, and what it takes from the page.
@MainActor
final class BoxTests: XCTestCase {
    private struct Case: Decodable {
        enum Step: Decodable {
            case count(Int), words(String)
            init(from decoder: Decoder) throws {
                let one = try decoder.singleValueContainer()
                if let count = try? one.decode(Int.self) { self = .count(count) } else { self = .words(try one.decode(String.self)) }
            }
            var json: Any { switch self { case let .count(count): count; case let .words(words): words } }
        }
        var text: String, left: String, right: String, caret: Int
        var a: [Step], b: [Step], a2: [Step], b2: [Step]
        var both: String, place: Int, moved: Int
    }

    private func change(_ steps: [Case.Step]) throws -> TextChange { try XCTUnwrap(TextChange(json: steps.map(\.json))) }

    /// The cases the page answers too (packages/composer-voice/test/words-link.test.mts).
    func testTheSameAnswersAsThePage() throws {
        let file = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "text-change.cases", withExtension: "json"))
        let cases = try JSONDecoder().decode([Case].self, from: Data(contentsOf: file))
        XCTAssertGreaterThan(cases.count, 300)
        for one in cases {
            let a = try change(one.a), b = try change(one.b)
            XCTAssertEqual(TextChange.between(one.text, one.left, caret: one.caret), a)
            XCTAssertEqual(TextChange.between(one.text, one.right), b)
            let (a2, b2) = try TextChange.cross(a, b)
            XCTAssertEqual(a2, try change(one.a2))
            XCTAssertEqual(b2, try change(one.b2))
            XCTAssertEqual(try b2.applied(to: one.left), one.both)
            XCTAssertEqual(try a2.applied(to: one.right), one.both)
            XCTAssertEqual(a.moved(one.place), one.moved)
        }
    }

    func testAChangeForAnotherTextIsRefused() {
        XCTAssertThrowsError(try TextChange.between("abc", "abcd").applied(to: "ab"))
        XCTAssertNil(TextChange(json: ["a", true as Any, ["x"]]))
        var link = WordsLink(text: "abc")
        XCTAssertThrowsError(try link.heard(.init(n: 3, seen: 0, change: .between("abc", "abcd"))))
    }

    func testWordsThatCrossedKeepTheirCaret() throws {
        var words = BoxWords()
        _ = words.open(.init(id: 1, chat: "a"), text: "turn it")
        XCTAssertNotNil(words.became("turn it!", caret: NSRange(location: 8, length: 0)))
        // The page wrote " on" before it had heard of the "!".
        let news = try XCTUnwrap(words.heard(1, .init(n: 0, seen: 0, change: .between("turn it", "turn it on"))))
        XCTAssertEqual(words.text, "turn it on!")
        XCTAssertFalse(news.caretIsTheirs, "the user's caret stays the user's while their letters are on the way")
        let next = try XCTUnwrap(words.heard(1, .init(n: 1, seen: 1, change: .between("turn it on!", "turn it on now!"))))
        XCTAssertTrue(next.caretIsTheirs)
    }

    func testWordsOfAPageThatWentComeBackOnce() {
        var words = BoxWords()
        _ = words.open(.init(id: 1, chat: "a"), text: "")
        _ = words.became("half a w", caret: NSRange(location: 8, length: 0))
        words.pageWent()
        XCTAssertNil(words.became("typed at no page", caret: NSRange()))
        XCTAssertEqual(words.open(.init(id: 1, chat: "a"), text: "half").again, "half a w")
        words.pageWent()
        let other = words.open(.init(id: 2, chat: "b"), text: "b's own")
        XCTAssertNil(other.again, "never in another chat")
        XCTAssertEqual(other.say?["word"] as? String, "keep")
        XCTAssertEqual(other.say?["chat"] as? String, "a")
    }

    func testASentMessageNeverComesBack() {
        var words = BoxWords()
        _ = words.open(.init(id: 1, chat: "a"), text: "hello")
        XCTAssertNotNil(words.sends())
        words.pageWent()
        XCTAssertNil(words.open(.init(id: 1, chat: "a"), text: "").again)
        _ = words.became("again", caret: NSRange(location: 5, length: 0))
        words.ends()
        XCTAssertNil(words.open(.init(id: 2, chat: "a"), text: "").again, "put away with the switch, the draft is the page's")
    }

    func testBetweenTwoChatsALetterIsStillTheLastOnes() {
        var words = BoxWords()
        XCTAssertFalse(words.takes)
        _ = words.open(.init(id: 1, chat: "a"), text: "")
        XCTAssertTrue(words.takes)
        words.leaves()
        XCTAssertFalse(words.takes)
        XCTAssertNil(words.sends(), "Send is for the chat the user sees")
        XCTAssertEqual(words.became("a", caret: NSRange(location: 1, length: 0))?["doc"] as? Int, 1)
    }

    private var window: UIWindow?
    private func box() -> (PageBox, BoxBridge) {
        let page = PageView(frame: .zero, configuration: .init())
        let box = PageBox(page: page)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 428, height: 926))
        box.frame = window.bounds
        window.addSubview(box)
        window.layoutIfNeeded()
        self.window = window
        return (box, box.bridge!)
    }

    func testTheBoxStaysAwayUntilThePageAsksAndSaysWhere() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
        let (box, bridge) = box()
        XCTAssertTrue(bridge.dock.isHidden)
        bridge.heard(["word": "place", "foot": 30.0])
        XCTAssertTrue(bridge.dock.isHidden, "no page asked")
        bridge.heard(["word": "show"])
        XCTAssertTrue(bridge.dock.isHidden, "the page still has its own")
        bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "draft", "caret": [5, 5]])
        bridge.heard(["word": "place", "foot": 30.0])
        box.layoutIfNeeded()
        XCTAssertFalse(bridge.dock.isHidden)
        XCTAssertEqual(bridge.dock.text, "draft")
        XCTAssertEqual(bridge.dock.frame.maxY, 896)
        bridge.heard(["word": "hide"])
        XCTAssertEqual(bridge.dock.alpha, 0)
        XCTAssertFalse(bridge.dock.isUserInteractionEnabled && bridge.dock.alpha > 0)
    }

    func testOnlyTheListedWordsAreRead() {
        let (_, bridge) = box()
        bridge.heard(["word": "eval", "text": "x"])
        bridge.heard(["text": "x"])
        bridge.heard(["word": "open", "doc": "1", "chat": 2, "text": ["x"]])
        bridge.heard(["word": "words", "doc": 1, "n": 0, "seen": 0, "change": [["x"]]])
        XCTAssertEqual(bridge.dock.text, "")
        XCTAssertTrue(bridge.dock.isHidden)
    }

    func testWhatIsSaidToThePageIsDataAndNotScript() throws {
        let nasty = "'); alert(1); //\u{2028}\"</script>"
        let script = try XCTUnwrap(BoxBridge.script(["word": "paste", "text": nasty]))
        XCTAssertTrue(script.hasPrefix("dispatchEvent(new CustomEvent('fire:box', { detail: {"))
        XCTAssertTrue(script.contains("\\\"<\\/script>"))
    }

    func testAPlainPasteIsTheFieldsAndAnyOtherThePages() {
        XCTAssertTrue(BoxField.plain("two\nlines, and a 🪔"))
        XCTAssertFalse(BoxField.plain("hidden\u{200B}word"))
        XCTAssertFalse(BoxField.plain(String(repeating: "a", count: 40_000)))
    }

    /// The controls never run into each other, on the smallest phone and the largest.
    func testTheSlimLineFits() {
        for width in [375.0, 390, 428, 440] {
            let (box, bridge) = box()
            box.frame.size.width = width
            bridge.heard(["word": "state", "hint": "Write, or tap to talk", "send": ["on": false, "name": "Send", "state": "idle"], "plus": true, "files": false,
                          "orb": ["mode": "conversation", "state": "idle", "name": "Start", "on": true, "slash": false, "transcribing": false],
                          "modes": ["conversation", "push-to-talk", "dictation"].map { ["id": $0, "name": $0, "chosen": $0 == "conversation", "on": true] },
                          "stop": ["on": true, "name": "Stop", "text": "Stop"], "model": ["text": "Opus 5.5", "short": "5.5", "more": "High", "name": "Model"],
                          "voice": ["code": "EN", "text": "Heart", "name": "Voice"], "quiet": false])
            bridge.heard(["word": "show"])
            bridge.heard(["word": "place", "foot": 30.0])
            box.setNeedsLayout()
            box.layoutIfNeeded()
            bridge.dock.layoutIfNeeded()
            func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
            let pieces = all(bridge.dock).filter { $0 is BoxModes || $0 is BoxNames || $0 is BoxStop || $0 is BoxOrb }
            let seen = pieces.map { $0.convert($0.bounds, to: bridge.dock) }
            XCTAssertEqual(seen.count, 4)
            let title = { (id: String) in (all(bridge.dock).first { $0.accessibilityIdentifier == id } as? UIButton)?.configuration?.title }
            // Where both have no room beside Stop, one button names them and asks which.
            let names = all(bridge.dock).compactMap { $0 as? UIButton }.filter { ["box.model", "box.voice"].contains($0.accessibilityIdentifier) && !$0.isHidden }
            XCTAssertTrue(title("box.model")?.contains("5.5") == true, "\(width)")
            XCTAssertTrue(names.count == 2 || (names.first?.showsMenuAsPrimaryAction == true && names.first?.accessibilityLabel == "Model, Voice"), "\(width)")
            for button in names { XCTAssertGreaterThanOrEqual(min(button.bounds.width, button.bounds.height), 44, "\(width)") }
            let stop = seen[pieces.firstIndex { $0 is BoxStop }!], orb = seen[pieces.firstIndex { $0 is BoxOrb }!]
            XCTAssertGreaterThanOrEqual(min(stop.width, stop.height), 44)
            XCTAssertGreaterThanOrEqual(orb.minX - stop.maxX, 12, "\(width): clear of the ring")
            for (i, one) in seen.enumerated() {
                XCTAssertTrue(bridge.dock.bounds.contains(one), "\(width): \(one)")
                for other in seen[(i + 1)...] { XCTAssertFalse(one.intersects(other), "\(width): \(one) \(other)") }
            }
        }
    }

    private func state(model: String = "Opus 5.5", short: String = "5.5", more: String = "High", voice: String = "Heart", hint: String = "Write, or tap to talk", stop: Bool = true, quiet: Bool = false) -> [String: Any] {
        var body: [String: Any] = [
            "word": "state", "hint": hint, "send": ["on": false, "name": "Send", "state": "idle"], "plus": true, "files": false,
            "orb": ["mode": "conversation", "state": "idle", "name": "Start", "on": true, "slash": false, "transcribing": false],
            "modes": ["conversation", "push-to-talk", "dictation"].map { ["id": $0, "name": $0, "chosen": $0 == "conversation", "on": true] },
            "model": ["text": model, "short": short, "more": more, "name": "Model"], "voice": ["code": "EN", "text": voice, "name": "Voice"], "quiet": quiet]
        if stop { body["stop"] = ["on": true, "name": "Stop", "text": "Stop"] }
        return body
    }

    /// A pass of layout only places things. Were it to change a button or the field as well, and the system to pass that up
    /// as "lay out again", the app would never leave the pass: the box drawn, and no finger heard anywhere in Fire.
    func testLayingOutTheBoxChangesNothingInIt() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
        for width in [375.0, 428] {
            let (box, bridge) = box()
            box.frame.size.width = width
            bridge.heard(["word": "show"])
            bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
            bridge.heard(["word": "place", "foot": 30.0])
            let passing = PassesUp()
            defer { passing.end() }
            for (body, text) in [(state(), ""), (state(model: "GPT-5.6 Codex Max", short: "5.6 Codex Max", voice: "Longest name"), "a line"),
                                 (state(stop: false, quiet: true), String(repeating: "many words over many lines ", count: 30))] {
                bridge.heard(body)
                bridge.dock.write(text, caret: nil, takes: true)
                box.layoutIfNeeded()
                XCTAssertLessThan(passing.changes, PassesUp.most, "\(width): the pass never ends")
                RunLoop.main.run(until: Date().addingTimeInterval(0.1))
                box.layoutIfNeeded()
                passing.changes = 0
                for _ in 0..<5 {
                    bridge.dock.setNeedsLayout()
                    box.setNeedsLayout()
                    box.layoutIfNeeded()
                }
                XCTAssertEqual(passing.changes, 0, "\(width): changed by a pass")
            }
        }
    }

    /// Nothing unseen of the box takes a finger: not a view the system puts in it, nor a box as high as the screen.
    func testOutsideItsPiecesTheFingerIsThePages() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
        let (box, bridge) = box(), dock = bridge.dock
        bridge.heard(state())
        bridge.heard(["word": "show"])
        bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
        bridge.heard(["word": "place", "foot": 30.0])
        box.layoutIfNeeded()
        XCTAssertEqual(dock.frame.height, dock.wantedHeight(width: 428))
        func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
        let page = try XCTUnwrap(box.subviews.first { $0 is PageView })
        let group = try XCTUnwrap(dock.subviews.first { $0 is UIVisualEffectView } as? UIVisualEffectView)
        let check = { (what: String) in
            for id in ["box.mode.dictation", "box.model", "box.plus", "box.field", "box.orb", "box.stop"] {
                let piece = try XCTUnwrap(all(dock).first { $0.accessibilityIdentifier == id })
                let hit = box.hitTest(piece.convert(CGPoint(x: piece.bounds.midX, y: piece.bounds.midY), to: box), with: nil)
                XCTAssertTrue(hit?.isDescendant(of: piece) == true, "\(what): \(id) has \(String(describing: hit))")
            }
            let modes = try XCTUnwrap(all(dock).first { $0 is BoxModes }), low = modes.convert(modes.bounds, to: box)
            // The top bar, the chat, the fade over the box, between the two rows, and under the box.
            for point in [CGPoint(x: 24, y: 71), CGPoint(x: 214, y: 400), CGPoint(x: 100, y: low.minY - 20), CGPoint(x: 100, y: low.maxY + 4), CGPoint(x: 100, y: 920)] {
                let hit = box.hitTest(point, with: nil)
                XCTAssertTrue(hit?.isDescendant(of: page) == true, "\(what): \(point) has \(String(describing: hit))")
            }
        }
        try check("as it is")
        dock.setContentHuggingPriority(.init(1), for: .vertical)
        box.setNeedsLayout()
        box.layoutIfNeeded()
        XCTAssertEqual(dock.frame.height, dock.wantedHeight(width: 428))
        dock.frame = box.bounds
        dock.layoutIfNeeded()
        for host in [group.contentView, dock] as [UIView] {
            host.addSubview(UIView(frame: host.bounds))
            try check("a view over \(type(of: host))")
        }
    }

    /// The room a name needs is worked out, not asked of the button: it is the same.
    func testTheNamesAreAsWideAsTheirButtons() throws {
        for (model, short, voice, quiet) in [("Opus 5.5", "5.5", "Heart", false), ("GPT-5.6 Codex Max", "5.6 Codex Max", "Longest name", false), ("Opus 5.5", "5.5", "Heart", true), ("i", "i", "Ågot ÆØ", false)] {
            let names = BoxNames()
            let said = try XCTUnwrap(BoxWord.State(body: state(model: model, short: short, voice: voice, quiet: quiet)))
            names.set(model: said.model, voice: said.voice, quiet: quiet)
            let buttons = names.contentView.subviews.compactMap { $0 as? UIButton }
            for room in stride(from: CGFloat(40), through: 420, by: 10) {
                names.fit(room)
                for (button, wide) in zip(buttons, [names.wide.model, names.wide.voice]) {
                    XCTAssertEqual(wide, button.isHidden ? 0 : max(44, ceil(button.intrinsicContentSize.width)), "\(model), \(voice) in \(room)")
                }
            }
        }
    }

    func testABoxThatStopsTheAppIsNotOfferedAtTheNextStart() throws {
        let store = try XCTUnwrap(UserDefaults(suiteName: "box-trial")), center = NotificationCenter.default
        store.removePersistentDomain(forName: "box-trial")
        func start(_ seconds: Double = 60) -> BoxTrial { BoxTrial(store: store, seconds: seconds) }
        let wait = { RunLoop.main.run(until: Date().addingTimeInterval(0.3)) }

        var app = start()
        XCTAssertFalse(app.failed)
        app.box(true)  // and the app never answers again
        app = start()
        XCTAssertTrue(app.failed)
        XCTAssertFalse(start().failed, "that once")

        app = start(0.1)
        app.box(true)
        wait()
        XCTAssertFalse(start().failed, "it kept running")

        app = start()
        app.box(true)
        center.post(name: UIApplication.willResignActiveNotification, object: nil)
        XCTAssertFalse(start().failed, "put away at once")

        app = start()
        app.box(true)
        app.box(false)
        XCTAssertFalse(start().failed, "covered by a sheet")
    }

    /// The themes as the page says them: what is read stands at 4.5 to 1, what is only seen at 3.
    func testAnAppThatStopsAnsweringIsEnded() {
        final class Count: @unchecked Sendable { var late = 0, stuck = 0 }
        func watch(traced: Bool = false, _ during: (BoxWatch) -> Void) -> Count {
            let count = Count()
            let watch = BoxWatch(every: 0.2, traced: { traced }, late: { count.late += 1 }, stuck: { count.stuck += 1 })
            watch.box(true)
            NotificationCenter.default.post(name: UIApplication.didBecomeActiveNotification, object: nil)
            during(watch)
            watch.box(false)
            return count
        }
        let runs = { RunLoop.main.run(until: Date().addingTimeInterval($0)) }, hangs = { Thread.sleep(forTimeInterval: $0) }

        var count = watch { _ in runs(2) }
        XCTAssertEqual([count.late, count.stuck], [0, 0], "it answers")
        count = watch { _ in runs(1); hangs(2) }
        XCTAssertEqual([count.late, count.stuck], [1, 1], "stuck, and long after it came up")
        count = watch { _ in
            NotificationCenter.default.post(name: UIApplication.willResignActiveNotification, object: nil)
            hangs(2)
        }
        XCTAssertEqual([count.late, count.stuck], [0, 0], "put away")
        count = watch(traced: true) { _ in hangs(2) }
        XCTAssertEqual([count.late, count.stuck], [0, 0], "a debugger")
        count = watch { watch in watch.box(false); hangs(2) }
        XCTAssertEqual([count.late, count.stuck], [0, 0], "the box is gone")
    }

    /// The pasteboard is another process, and the phone's once never answered: Fire hung as the field took the keyboard.
    func testTheFieldNeverWaitsForThePasteboard() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene), field = BoxField()
        window.rootViewController = UIViewController()
        window.rootViewController?.view.addSubview(field)
        field.frame = CGRect(x: 20, y: 200, width: 300, height: 44)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        try Asked.watching {
            XCTAssertTrue(field.becomeFirstResponder())
            RunLoop.main.run(until: Date().addingTimeInterval(1))
            XCTAssertEqual(Asked.names, [], "as it takes the keyboard")
            if #available(iOS 18.0, *) { XCTAssertFalse(field.supportsAdaptiveImageGlyph) }
            XCTAssertTrue(field.canPerformAction(#selector(UIResponder.paste(_:)), withSender: nil))
            for action in [#selector(UIResponder.pasteAndMatchStyle(_:)), #selector(UIResponder.copy(_:)), #selector(UIResponder.selectAll(_:))] {
                _ = field.canPerformAction(action, withSender: nil)
            }
            XCTAssertEqual(Asked.names, [], "for the items over the words")
            field.paste(nil)
            XCTAssertEqual(Asked.names, [], "for a paste")
            field.resignFirstResponder()
        }
    }

    func testEveryThemeCanBeRead() throws {
        for (ground, fill, ink, faint, accent, alert) in [
            ([255, 255, 255], [247, 247, 247], [23, 23, 23], [107, 114, 128], [203, 188, 157], [127, 7, 42]),
            ([41, 36, 45], [51, 46, 57], [245, 240, 246], [170, 160, 173], [203, 188, 157], [201, 113, 134]),
            ([238, 235, 226], [231, 226, 215], [36, 32, 24], [112, 104, 90], [178, 137, 61], [126, 41, 66]),
        ] as [([Int], [Int], [Int], [Int], [Int], [Int])] {
            let rgb = { (c: [Int]) in "rgb(\(c[0]), \(c[1]), \(c[2]))" }
            var body = Dictionary(uniqueKeysWithValues: BoxLook().names.map { ($0, rgb(faint)) })
            body.merge(["surface-card": rgb(ground), "surface-muted": rgb(fill), "text-primary": rgb(ink), "accent": rgb(accent), "status-error": rgb(alert)]) { $1 }
            let look = try XCTUnwrap(BoxLook(body: body))
            XCTAssertGreaterThanOrEqual(look.lit.contrast(look.fill), 3)
            XCTAssertGreaterThanOrEqual(look.faint.readable(on: look.fill, ink: look.ink).contrast(look.fill), 4.5)
            XCTAssertGreaterThanOrEqual(look.alert.readable(on: look.fill, ink: look.ink).contrast(look.fill), 4.5)
            body["accent"] = nil
            XCTAssertNil(BoxLook(body: body), "a colour the page didn't say")
        }
    }

    func testFiresIconsAndLetterAreInTheApp() {
        for icon in FireLook.Icon.allCases {
            let box = FirePath.read(icon.path).boundingBox
            XCTAssertTrue(CGRect(x: 0, y: 0, width: 256, height: 256).contains(box) && box.width > 100, icon.rawValue)
        }
        XCTAssertEqual(UIFont.fire(16).fontName, "DMSans-Regular")
    }

    func testTheWaveTakesOnlyPointsInItsBox() {
        let (_, bridge) = box()
        bridge.heard(["word": "level", "wave": [16.0, 12.5, 20.0], "part": 0.5])
        XCTAssertEqual(bridge.dock.heard, .init(points: [16, 12.5, 20], part: 0.5))
        bridge.heard(["word": "level", "wave": [16.0, 4000.0], "part": 0.5])
        bridge.heard(["word": "level", "wave": ["x"], "part": 0.5])
        XCTAssertEqual(bridge.dock.heard.points.count, 3)
    }
}

/// Stands in for a system that passes a button's or the field's change up: all it stands in is to be laid out again.
@MainActor
private final class PassesUp {
    /// Where it stops passing them up, so that a pass without end fails the test and doesn't hang it.
    static let most = 200
    var changes = 0
    private var undo: [() -> Void] = []

    init() {
        watch(UIButton.self, NSSelectorFromString("setConfiguration:")) { old, sel, block in
            typealias Set = @convention(c) (UIView, Selector, AnyObject?) -> Void
            let set = unsafeBitCast(old, to: Set.self)
            return { (view: UIView, value: AnyObject?) in set(view, sel, value); block(view) } as @convention(block) (UIView, AnyObject?) -> Void
        }
        watch(UITextView.self, #selector(setter: UIScrollView.isScrollEnabled)) { old, sel, block in
            typealias Set = @convention(c) (UIView, Selector, Bool) -> Void
            let set = unsafeBitCast(old, to: Set.self)
            return { (view: UIView, value: Bool) in set(view, sel, value); block(view) } as @convention(block) (UIView, Bool) -> Void
        }
    }

    private func watch(_ kind: AnyClass, _ name: Selector, _ make: (IMP, Selector, @escaping (UIView) -> Void) -> Any) {
        guard let method = class_getInstanceMethod(kind, name) else { return XCTFail("\(name)") }
        let old = method_getImplementation(method)
        method_setImplementation(method, imp_implementationWithBlock(make(old, name) { [weak self] in self?.changed($0) }))
        undo.append { method_setImplementation(method, old) }
    }

    private func changed(_ view: UIView) {
        changes += 1
        guard changes < Self.most else { return }
        var up = view.superview
        while let now = up { now.setNeedsLayout(); up = now.superview }
    }

    func end() { undo.forEach { $0() } }
}

/// Who asks the pasteboard something while the main thread waits. The two doors UIKit and Fire go through: the general
/// pasteboard, and the pictures UIKit pins to it to see whether a field would take them.
private enum Asked {
    nonisolated(unsafe) static var names: [String] = []

    static func watching(_ work: () throws -> Void) throws {
        let pin = NSSelectorFromString("_pinItemProviders:forPasteboardNamed:withExpirationDate:"), general = NSSelectorFromString("generalPasteboard")
        let pins = class_getClassMethod(UIPasteboard.self, pin), boards = try XCTUnwrap(class_getClassMethod(UIPasteboard.self, general))
        names = []
        let board = method_getImplementation(boards)
        let ask: @convention(block) (AnyObject) -> AnyObject? = { me in
            if Thread.isMainThread { names.append("general") }
            return unsafeBitCast(board, to: (@convention(c) (AnyObject, Selector) -> AnyObject?).self)(me, general)
        }
        method_setImplementation(boards, imp_implementationWithBlock(ask))
        defer { method_setImplementation(boards, board) }
        guard let pins else { return try work() }
        let pinned = method_getImplementation(pins)
        let hold: @convention(block) (AnyObject, AnyObject?, AnyObject?, AnyObject?) -> Void = { me, items, name, date in
            if Thread.isMainThread { names.append("pin") }
            unsafeBitCast(pinned, to: (@convention(c) (AnyObject, Selector, AnyObject?, AnyObject?, AnyObject?) -> Void).self)(me, pin, items, name, date)
        }
        method_setImplementation(pins, imp_implementationWithBlock(hold))
        defer { method_setImplementation(pins, pinned) }
        try work()
    }
}
