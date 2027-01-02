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
        // The device's own kind of window: the room decides the layout, not the device. It is said, for an open folding phone's
        // own screen has the tablet's.
        let size = UIDevice.current.userInterfaceIdiom == .pad ? CGSize(width: 1210, height: 834) : CGSize(width: 428, height: 926)
        let box = PageBox(page: page, room: Room(width: size.width, height: size.height))
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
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

    // MARK: The iPad's

    /// Where the page says the box stands. An iPhone reads only `foot`.
    private func stands(_ bridge: BoxBridge, foot: Double = 24, left: Double, width: Double, words: Double = 696) {
        bridge.heard(["word": "place", "foot": foot, "typing": 0.0, "left": left, "width": width, "words": words])
    }

    func testOnAnIPadTheBoxStandsInItsPane() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
        let (box, bridge) = box(), dock = bridge.dock
        box.frame.size = CGSize(width: 1210, height: 834)
        bridge.heard(["word": "show"])
        bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
        bridge.heard(["word": "place", "foot": 24.0])
        XCTAssertTrue(dock.isHidden, "a place without its pane")
        func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
        let frame = { (id: String) in
            let piece = try XCTUnwrap(all(dock).first { $0.accessibilityIdentifier == id })
            return piece.convert(piece.bounds, to: box)
        }
        for (left, width) in [(48.0, 578.0), (632, 578), (48, 390)] {
            stands(bridge, left: left, width: width)
            bridge.heard(state())
            box.layoutIfNeeded()
            dock.layoutIfNeeded()
            XCTAssertFalse(dock.isHidden)
            XCTAssertEqual(dock.frame.minX, left)
            XCTAssertEqual(dock.frame.width, width)
            XCTAssertEqual(dock.frame.maxY, 810)
            for id in ["box.plus", "box.mode", "box.permission", "box.orb", "box.stop", "box.field"] {
                XCTAssertTrue(dock.frame.contains(try frame(id)), "\(width): \(id)")
            }
        }
        // A wide pane: no wider than the chat's words, and in the middle as they are.
        stands(bridge, left: 48, width: 1162)
        box.layoutIfNeeded()
        dock.layoutIfNeeded()
        let first = try frame("box.plus"), last = try frame("box.orb")
        XCTAssertGreaterThanOrEqual(first.minX, 48 + (1162 - 696) / 2 - 1)
        XCTAssertLessThanOrEqual(last.maxX, 48 + (1162 + 696) / 2 + 1)
        // Turned, before the page has said where the pane is now: the same part of the window.
        stands(bridge, left: 605, width: 605)
        box.layoutIfNeeded()
        box.frame.size = CGSize(width: 834, height: 1210)
        box.layoutIfNeeded()
        XCTAssertEqual(dock.frame.minX, 417, accuracy: 1)
        XCTAssertEqual(dock.frame.width, 417, accuracy: 1)
    }

    func testAPassOfLayoutChangesNothingInAPaneEither() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
        for width in [320.0, 390, 578, 1162] {
            let (box, bridge) = box()
            box.frame.size = CGSize(width: 1210, height: 834)
            bridge.heard(["word": "show"])
            bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
            stands(bridge, left: 48, width: width)
            let passing = PassesUp()
            defer { passing.end() }
            for (body, text) in [(state(), ""), (state(stop: false, quiet: true), String(repeating: "many words over many lines ", count: 30))] {
                bridge.heard(body)
                bridge.dock.write(text, caret: nil, takes: true)
                box.layoutIfNeeded()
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

    func testAnIPadAnswersOnlyAPageThatKnowsPanes() {
        let page = PageView(frame: .zero, configuration: .init())
        XCTAssertNil(BoxBridge(page: page, pad: true).answer(["word": "hello", "v": 1]))
        XCTAssertEqual(BoxBridge(page: PageView(frame: .zero, configuration: .init()), pad: true).answer(["panes": true])?["pad"] as? Bool, true)
        let phone = BoxBridge(page: PageView(frame: .zero, configuration: .init())).answer(["word": "hello", "v": 1])
        XCTAssertEqual(phone?.count, 2, "the iPhone's answer is what it was")
    }

    func testWhichKeysOfARealKeyboardAreFires() throws {
        XCTAssertNil(BoxKeys(body: ["chords": "Meta+KeyD", "list": false]))
        var keys = try XCTUnwrap(BoxKeys(body: ["chords": ["Meta+KeyD", "Meta+KeyF", "Shift+Meta+Enter", "Meta+KeyC", "Ctrl+Digit1"], "list": false]))
        XCTAssertTrue(keys.takes("KeyD", .command))
        XCTAssertTrue(keys.takes("Enter", [.command, .shift]))
        XCTAssertTrue(keys.takes("Digit1", [.control, .alphaShift]), "Caps Lock is no part of a shortcut")
        XCTAssertTrue(keys.takes("Escape", []))
        XCTAssertTrue(keys.takes("Tab", .shift))
        for (code, flags) in [("KeyD", []), ("KeyC", .command), ("KeyV", .command), ("Enter", []), ("Enter", .shift), ("ArrowUp", []), ("KeyK", .command)] as [(String, UIKeyModifierFlags)] {
            XCTAssertFalse(keys.takes(code, flags), "\(code) is the text's")
        }
        keys.list = true
        XCTAssertTrue(keys.takes("ArrowUp", []))
        XCTAssertFalse(keys.takes("ArrowLeft", []))
        // What iPadOS would keep for its own menus is asked for by name, and says the same key.
        let commands = keys.commands(Selector(("command:")))
        XCTAssertEqual(Set(commands.compactMap(BoxKeys.Key.init).map(\.code)), ["KeyD", "KeyF", "Digit1", "Escape"])
        XCTAssertTrue(commands.allSatisfy(\.wantsPriorityOverSystemBehavior))
        let find = try XCTUnwrap(commands.first { $0.input == "f" })
        XCTAssertEqual(BoxKeys.Key(find), BoxKeys.Key(code: "KeyF", name: "f", flags: .command))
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
            stands(bridge, foot: 30, left: 0, width: width)
            box.setNeedsLayout()
            box.layoutIfNeeded()
            bridge.dock.layoutIfNeeded()
            func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
            let pieces = all(bridge.dock).filter { $0 is BoxFold || $0 is BoxNames || $0 is BoxStop || $0 is BoxOrb }
            let seen = pieces.map { $0.convert($0.bounds, to: bridge.dock) }
            XCTAssertEqual(seen.count, 5)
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

    private func state(model: String = "Opus 5.5", short: String = "5.5", more: String = "High", voice: String = "Heart", hint: String = "Write, or tap to talk", stop: Bool = true, quiet: Bool = false, aside: Bool = false, permission: String? = "ask") -> [String: Any] {
        var body: [String: Any] = [
            "word": "state", "hint": hint, "send": ["on": false, "name": "Send", "state": "idle"], "plus": true, "files": false,
            "orb": ["mode": "conversation", "state": "idle", "name": "Start", "on": true, "slash": false, "transcribing": false],
            "modes": ["conversation", "push-to-talk", "dictation"].map { ["id": $0, "name": $0, "chosen": $0 == "conversation", "on": true] },
            "model": ["text": model, "short": short, "more": more, "name": "Model"], "voice": ["code": "EN", "text": voice, "name": "Voice"], "quiet": quiet]
        if stop { body["stop"] = ["on": true, "name": "Stop", "text": "Stop"] }
        if let permission {
            let all = [("ask", "Ask for approval"), ("accept-edits", "Accept edits"), ("auto", "Approve for me"), ("full-access", "Full access")]
            body["permission"] = ["name": "Permissions " + all.first { $0.0 == permission }!.1, "mode": permission,
                                  "choices": all.map { ["id": $0.0, "name": $0.1, "mode": $0.0, "chosen": $0.0 == permission, "on": true] }]
        }
        if aside {
            body["aside"] = ["speaker": ["name": "Mute replies", "on": true, "pressed": false],
                             "settings": ["name": "Open voice settings", "on": true, "pressed": false],
                             "id": ["name": "Turn Voice ID on", "on": false, "pressed": false]]
        }
        return body
    }

    /// The voice bay's left column, as on the Mac: the speaker, the gear and Voice ID, top to bottom, beside the wheel. Each
    /// answers a finger over the column's width and a third of the box's height; the column stands in the middle between the
    /// rows and the wheel's disc, level with the wheel, on nothing else. Stop is Fire's long one where the names stay whole.
    func testTheVoiceBaysColumnStandsBesideTheWheel() throws {
        func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
        for (width, stop) in [(375.0, false), (375, true), (402, true), (428, true), (834, true)] {
            let (box, bridge) = box(), dock = bridge.dock
            box.frame.size.width = width
            bridge.heard(["word": "show"])
            bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
            stands(bridge, foot: 30, left: 0, width: width)
            bridge.heard(state(stop: stop, aside: true))
            RunLoop.main.run(until: Date().addingTimeInterval(0.8))
            box.layoutIfNeeded()
            let at = { (id: String) throws -> CGRect in
                let piece = try XCTUnwrap(all(dock).first { $0.accessibilityIdentifier == id }, id)
                XCTAssertFalse(piece.isHidden, id)
                return piece.convert(piece.bounds, to: dock)
            }
            let three = try ["box.speaker", "box.settings", "box.id"].map(at), orb = try at("box.orb"), field = try at("box.field")
            let named = ["box.speaker", "box.settings", "box.id"].compactMap { id in all(dock).first { $0.accessibilityIdentifier == id }?.accessibilityLabel }
            XCTAssertEqual(named, ["Mute replies", "Open voice settings", "Turn Voice ID on"], "\(width)")
            for (i, one) in three.enumerated() {
                XCTAssertEqual(one.width, width > 480 ? 44 : 39, "\(width): a finger's width, less at the wheel's side on a phone")
                XCTAssertGreaterThanOrEqual(one.height, 40, "\(width): a third of the box")
                if i > 0 { XCTAssertEqual(one.minY, three[i - 1].maxY, accuracy: 0.5, "\(width): top to bottom, one under the other") }
                XCTAssertFalse(one.intersects(orb.insetBy(dx: 2, dy: 2)) && one.maxX > orb.minX + 2, "\(width): off the wheel")
            }
            let column = three[0].union(three[2]), rows = field.maxX
            XCTAssertEqual(orb.width, 88, accuracy: 0.5, "the wheel, a little smaller")
            XCTAssertEqual(column.midY, orb.midY, accuracy: 0.5, "\(width): level with the wheel")
            let disc = orb.minX + (orb.width - FireLook.Wheel.face * orb.width / FireLook.Wheel.size) / 2
            let gear = try XCTUnwrap(all(dock).first { $0.accessibilityIdentifier == "box.settings" }?.subviews.first { $0 is UIImageView && !$0.isHidden && $0.bounds.width == BoxAside.Size.gearIcon })
            XCTAssertEqual(gear.convert(gear.bounds, to: dock).midX, (rows + disc) / 2, accuracy: 0.5, "\(width): in the middle between the rows and the disc")
            XCTAssertGreaterThanOrEqual(disc - column.maxX, 9, "\(width): the wheel keeps its own")
            XCTAssertGreaterThanOrEqual(column.minX, rows - 0.5, "\(width): off the field")
            // The modes' circle and the permission's, each a finger wide; what they leave goes to the names.
            let folds = try ["box.mode", "box.permission"].map(at)
            for one in folds { XCTAssertEqual(one.size, CGSize(width: 44, height: 44), "\(width)") }
            let model = try at("box.model")
            let title = (all(dock).first { $0.accessibilityIdentifier == "box.model" } as? UIButton)?.configuration?.title ?? ""
            XCTAssertGreaterThanOrEqual(model.width, 44, "\(width)")
            XCTAssertGreaterThanOrEqual(model.minX, folds[1].maxX, "\(width)")
            XCTAssertTrue(title.contains("5.5"), "\(width): \(title)")
            if stop {
                let stopped = try at("box.stop")
                XCTAssertLessThanOrEqual(stopped.maxX, column.minX + 0.5, "\(width): off Stop")
                XCTAssertEqual(stopped.width > 44, width > 480, "\(width): the long Stop only where the names stay whole")
                XCTAssertLessThanOrEqual(model.maxX, stopped.minX, "\(width): the name ends before Stop")
                if width == 402 { XCTAssertEqual(title, "OPUS 5.5", "an iPhone 17: the model's whole name beside Stop") }
                if width == 375 { XCTAssertEqual(title, "5.5", "the narrowest: its short name") }
            }
        }
    }

    /// The speaking modes and the permission each have one circle, with the chosen one's icon; the choices are in its menu.
    /// Both circles and the pieces beside them stand as far apart as the rest of the box.
    func testEachFoldShowsWhatIsChosen() throws {
        func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
        for width in [375.0, 402, 440, 834] {
            let (box, bridge) = box(), dock = bridge.dock
            box.frame.size.width = width
            bridge.heard(["word": "show"])
            bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
            stands(bridge, foot: 30, left: 0, width: width)
            let folds = all(dock).compactMap { $0 as? BoxFold }
            XCTAssertEqual(folds.count, 2)
            let modes = folds[0], permission = folds[1], ids = ["conversation", "push-to-talk", "dictation"]
            for (id, chosen) in zip(ids + ["dictation"], ["ask", "accept-edits", "auto", "full-access"]) {
                var said = state(aside: true, permission: chosen)
                said["modes"] = ids.map { ["id": $0, "name": $0, "chosen": $0 == id, "on": true] }
                bridge.heard(said)
                box.layoutIfNeeded()
                dock.layoutIfNeeded()
                XCTAssertEqual(modes.face.icon, .mode(id))
                XCTAssertEqual(modes.choices.map(\.id), ids)
                XCTAssertEqual(permission.face.icon, .permission(chosen))
                XCTAssertEqual(permission.face.ink, chosen == "full-access" ? FireLook.Permission.full : FireLook.Permission.ink)
                XCTAssertEqual(permission.choices.count, 4)
                let lit = try XCTUnwrap(modes.contentView.subviews.first { !($0 is UIButton) }).frame
                XCTAssertEqual(lit, CGRect(x: 7, y: 7, width: 30, height: 30))
            }
            let at = { (view: UIView) in view.convert(view.bounds, to: dock) }
            let names = try XCTUnwrap(all(dock).first { $0 is BoxNames }), plus = try XCTUnwrap(all(dock).first { $0.accessibilityIdentifier == "box.plus" })
            let field = try XCTUnwrap(all(dock).first { $0.accessibilityIdentifier == "box.field" })
            XCTAssertEqual(at(permission).minX - at(modes).maxX, 8, accuracy: 0.5, "\(width)")
            XCTAssertEqual(at(names).minX - at(permission).maxX, 8, accuracy: 0.5, "\(width)")
            XCTAssertEqual(at(field).minY - at(names).maxY, 8, accuracy: 0.5, "\(width)")
            XCTAssertEqual(at(field).height, 52, "\(width): the words and the meter have their room")
            XCTAssertEqual(at(plus).midY, at(field).midY, accuracy: 0.5, "\(width)")
            XCTAssertEqual(at(plus).minX, at(modes).minX, accuracy: 0.5, "\(width)")
            for fold in folds {
                XCTAssertEqual(fold.bounds.size, CGSize(width: 44, height: 44))
                XCTAssertTrue(fold.hitTest(CGPoint(x: 1, y: 22), with: nil) is UIButton, "\(width): to its edge")
            }
            // Nothing to choose: the circle keeps its place, and answers nothing.
            bridge.heard(state(aside: true, permission: nil))
            XCTAssertFalse(permission.isHidden)
            XCTAssertFalse(try XCTUnwrap(permission.contentView.subviews.compactMap { $0 as? UIButton }.first).isEnabled)
        }
    }

    /// A tap and a hold both open a circle's menu, which has every choice in Fire's order with the chosen one ticked; VoiceOver
    /// hears what each circle is and what it stands on. A pick goes to the page, the one that is chosen already does not.
    func testEachFoldSaysWhatItIsAndOffersItsChoices() throws {
        func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
        let (_, bridge) = box(), dock = bridge.dock
        bridge.heard(state(permission: "full-access"))
        let button = { (id: String) in try XCTUnwrap(all(dock).first { $0.accessibilityIdentifier == id } as? UIButton) }
        let mode = try button("box.mode"), permission = try button("box.permission")
        XCTAssertEqual([mode.accessibilityLabel, mode.accessibilityValue], ["Voice mode", "conversation"])
        XCTAssertEqual(permission.accessibilityLabel, "Permissions Full access")
        for one in [mode, permission] {
            XCTAssertTrue(one.showsMenuAsPrimaryAction && one.isContextMenuInteractionEnabled, "the system opens it, by a tap or a hold")
            XCTAssertEqual(one.preferredMenuElementOrder, .fixed)
        }
        let folds = all(dock).compactMap { $0 as? BoxFold }
        for (fold, names, chosen) in [(folds[0], ["conversation", "push-to-talk", "dictation"], 0), (folds[1], ["Ask for approval", "Accept edits", "Approve for me", "Full access"], 3)] {
            var picked: [String] = []
            fold.choose = { picked.append($0) }
            let rows = fold.rows.compactMap { $0 as? UIAction }
            XCTAssertEqual(rows.map(\.title), names)
            XCTAssertEqual(rows.map { $0.state == .on }, names.indices.map { $0 == chosen })
            XCTAssertTrue(rows.allSatisfy { $0.image != nil && !$0.attributes.contains(.disabled) })
            for row in rows { row.performWithSender(nil, target: nil) }
            XCTAssertEqual(picked.count, names.count - 1)
        }
    }

    /// In the narrowest pane or phone each piece is whole or away, beside Stop too.
    func testInTheNarrowestNothingIsASliver() throws {
        func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
        for width in [320.0, 340, 360] {
            for stop in [false, true] {
                let (box, bridge) = box(), dock = bridge.dock
                box.frame.size.width = width
                bridge.heard(["word": "show"])
                bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
                stands(bridge, foot: 30, left: 0, width: width)
                bridge.heard(state(stop: stop, aside: true))
                RunLoop.main.run(until: Date().addingTimeInterval(0.8))
                box.layoutIfNeeded()
                dock.layoutIfNeeded()
                let names = try XCTUnwrap(all(dock).first { $0 is BoxNames } as? BoxNames), folds = all(dock).filter { $0 is BoxFold }
                XCTAssertTrue(names.frame.width == 0 || names.frame.width >= 44, "\(width) \(stop): \(names.frame.width)")
                XCTAssertTrue(stop || names.frame.width >= 44, "\(width)")
                XCTAssertEqual(names.contentView.isHidden, names.frame.width == 0, "\(width) \(stop): no name without its piece")
                XCTAssertTrue(folds.allSatisfy { $0.frame.width == 44 && !$0.isHidden })
                if stop { XCTAssertGreaterThanOrEqual(try XCTUnwrap(all(dock).first { $0 is BoxStop }).frame.minX, folds[1].frame.maxX) }
            }
        }
    }

    /// The context's meter is Fire's own size, in the middle of the box, and fills with what is used; it is there when nothing is.
    func testTheMeterShowsHowMuchIsUsed() throws {
        func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
        let (box, bridge) = box(), dock = bridge.dock
        bridge.heard(["word": "show"])
        bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
        stands(bridge, foot: 30, left: 0, width: 428)
        let meter = try XCTUnwrap(all(dock).first { $0 is BoxMeter })
        for (part, wide) in [(nil, 0), (0.25, 12), (1.0, 48)] as [(Double?, CGFloat)] {
            var said = state()
            if let part { said["context"] = ["name": "Context", "part": part, "critical": part >= 0.9] }
            bridge.heard(said)
            box.layoutIfNeeded()
            dock.layoutIfNeeded()
            meter.layoutIfNeeded()
            XCTAssertEqual(meter.bounds.size, CGSize(width: 48, height: 4))
            XCTAssertEqual(meter.frame.midX, try XCTUnwrap(meter.superview).bounds.midX, accuracy: 0.5)
            XCTAssertEqual(try XCTUnwrap(meter.subviews.first).frame.width, wide, accuracy: 0.01)
            XCTAssertFalse(meter.isHidden)
        }
        // The line stands in the middle of what is over the meter, whatever the number of lines; the meter has its room under it.
        let field = try XCTUnwrap(all(dock).first { $0 is BoxField } as? BoxField), plate = try XCTUnwrap(meter.superview)
        for lines in [1, 2, 4] {
            let text = Array(repeating: "beans", count: lines).joined(separator: "\n")
            bridge.heard(["word": "open", "doc": lines + 1, "chat": "a", "text": text, "caret": [0, 0]])
            RunLoop.main.run(until: Date().addingTimeInterval(0.8))
            box.layoutIfNeeded()
            dock.layoutIfNeeded()
            XCTAssertEqual(plate.bounds.height, 30 + 22 * CGFloat(lines), accuracy: 0.5, "\(lines)")
            XCTAssertEqual(plate.bounds.height - meter.frame.maxY, 8, accuracy: 0.5)
            let over = field.textContainerInset.top + 0.5  // a line has its spare room over the letters
            XCTAssertEqual(over, 9, accuracy: 0.1)
            XCTAssertEqual(meter.frame.minY - (over + 22 * CGFloat(lines)), over, accuracy: 0.6, "\(lines)")
        }
    }

    /// What the names say beside the modes on an iPhone 17 and at 428.
    func testTheNamesKeepTheirWordsOnAPhone() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
        func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
        for (width, stop, quiet, words, downs) in [(402.0, true, false, ["OPUS 5.5"], false), (402, false, true, ["5.5", "Stop audio"], false),
                                                   (428, true, false, ["OPUS 5.5", "Heart"], false), (428, false, false, ["OPUS 5.5", "Heart"], true),
                                                   (428, false, true, ["OPUS 5.5", "Stop audio"], false)] {
            let (box, bridge) = box(), dock = bridge.dock
            box.frame.size.width = width
            bridge.heard(["word": "show"])
            bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
            stands(bridge, foot: 30, left: 0, width: width)
            bridge.heard(state(stop: stop, quiet: quiet, aside: true))
            RunLoop.main.run(until: Date().addingTimeInterval(0.1))
            let names = try XCTUnwrap(all(dock).first { $0 is BoxNames } as? BoxNames)
            let shown = names.contentView.subviews.compactMap { $0 as? UIButton }.filter { !$0.isHidden }
            XCTAssertEqual(shown.map { $0.configuration?.title ?? "" }, words, "\(width) stop \(stop) quiet \(quiet)")
            if downs { XCTAssertTrue(shown.allSatisfy { $0.configuration?.image != nil }, "\(width): the chevrons") }
        }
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
            for id in ["box.mode", "box.permission", "box.model", "box.plus", "box.field", "box.orb", "box.stop"] {
                let piece = try XCTUnwrap(all(dock).first { $0.accessibilityIdentifier == id })
                let hit = box.hitTest(piece.convert(CGPoint(x: piece.bounds.midX, y: piece.bounds.midY), to: box), with: nil)
                XCTAssertTrue(hit?.isDescendant(of: piece) == true, "\(what): \(id) has \(String(describing: hit))")
            }
            let modes = try XCTUnwrap(all(dock).first { $0 is BoxFold }), low = modes.convert(modes.bounds, to: box)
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

    /// Words that come as they are spoken, in pieces: each line has the same height, and where they scroll the top line and
    /// the last are whole.
    func testALongTextIsSeenInWholeLines() throws {
        let (box, bridge) = box(), dock = bridge.dock
        bridge.heard(state(stop: false))
        bridge.heard(["word": "show"])
        bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
        stands(bridge, foot: 30, left: 0, width: 428)
        box.layoutIfNeeded()
        func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
        let field = try XCTUnwrap(all(dock).first { $0 is BoxField } as? BoxField)
        var said = ""
        for piece in 0..<24 {
            let next = said + (said.isEmpty ? "" : " ") + "lamps in the hall"
            dock.change(.between(said, next), to: next, caret: NSRange(location: next.utf16.count, length: 0))
            said = next
            box.layoutIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.03))
            let edges = field.textContainerInset.top + field.textContainerInset.bottom
            let lines = (field.contentSize.height - edges) / field.high
            XCTAssertEqual(lines, lines.rounded(), accuracy: 0.02, "\(piece): \(field.contentSize.height), lines of \(field.high)")
            let top = field.contentOffset.y / field.high
            XCTAssertEqual(top, top.rounded(), accuracy: 0.02, "\(piece): begins at \(field.contentOffset.y)")
        }
        XCTAssertTrue(field.isScrollEnabled)
        XCTAssertEqual(field.bounds.height, field.high * 6 + 22 + FireLook.Row.more, accuracy: 0.5, "six lines")
        XCTAssertEqual(field.contentOffset.y, field.contentSize.height - field.bounds.height, accuracy: 1, "the last words are in sight")
    }

    /// The end of a dictated phrase that may still change is lighter. Only its tone: the words, a selection and what the
    /// user types stay as they are, and a Fire that says nothing of it has every word in ink.
    func testTheWordsThatMayStillChangeAreLighter() throws {
        let (box, bridge) = box(), dock = bridge.dock
        bridge.heard(state(stop: false))
        bridge.heard(["word": "show"])
        bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
        bridge.heard(["word": "place", "foot": 30.0])
        box.layoutIfNeeded()
        func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
        let field = try XCTUnwrap(all(dock).first { $0 is BoxField } as? BoxField)
        func light() -> String {
            let ink = field.textStorage.length > 0 ? dock.look.ink : nil
            var out = ""
            field.textStorage.enumerateAttribute(.foregroundColor, in: NSRange(location: 0, length: field.textStorage.length)) { has, range, _ in
                if has as? UIColor != ink { out += (field.text as NSString).substring(with: range) }
            }
            return out
        }
        func words(_ n: Int, _ change: Any, _ caret: [Int], _ more: [String: Any] = [:]) {
            bridge.heard(["word": "words", "doc": 1, "n": n, "seen": 0, "change": change, "caret": caret].merging(more) { $1 })
        }
        words(0, ["Turn on the"], [11, 11])
        XCTAssertEqual(light(), "", "an older Fire")
        words(1, [11, " hall lamp"], [21, 21], ["tail": [12, 21]])
        XCTAssertEqual(light(), "hall lamp")
        XCTAssertEqual(field.selectedRange, NSRange(location: 21, length: 0))
        words(2, [17, "light", -4], [5, 7], ["tail": [17, 22]])
        XCTAssertEqual(field.text, "Turn on the hall light")
        XCTAssertEqual(light(), "light")
        XCTAssertEqual(field.selectedRange, NSRange(location: 5, length: 2), "the user's selection")
        // The user types before it, and the page has not heard of it yet.
        field.selectedRange = NSRange(location: 0, length: 0)
        field.types()
        field.insertText("So ")
        XCTAssertEqual(light(), "light")
        words(3, [22, " now"], [26, 26], ["tail": [17, 26]])
        XCTAssertEqual(field.text, "So Turn on the hall light now")
        XCTAssertEqual(light(), "light now")
        XCTAssertEqual(field.selectedRange, NSRange(location: 3, length: 0))
        let same = dock.look
        dock.look = same
        XCTAssertEqual(light(), "light now", "in another theme too")
        words(4, NSNull(), [0, 0], ["tail": NSNull()])
        XCTAssertEqual(field.text, "So Turn on the hall light now")
        XCTAssertEqual(light(), "", "settled as they were")
        XCTAssertEqual(field.selectedRange, NSRange(location: 3, length: 0))
    }

    /// A kept draft of spaces and empty lines is no message: no Send, and the hint as in an empty box.
    func testABlankTextIsNoMessage() throws {
        let (box, bridge) = box(), dock = bridge.dock
        bridge.heard(state(stop: false))
        bridge.heard(["word": "show"])
        bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
        func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
        let send = try XCTUnwrap(all(dock).first { $0.accessibilityIdentifier == "box.send" })
        for (text, gone) in [("", true), ("  ", true), ("\n\n", true), ("a", false), (" a\n", false)] {
            dock.write(text, caret: nil, takes: true)
            box.layoutIfNeeded()
            XCTAssertEqual(send.isHidden, gone, text.debugDescription)
        }
    }

    /// Without Stop its room is the names'; with it, the piece ends before it.
    func testTheNamesHaveTheRoomThatIsThere() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
        let (box, bridge) = box(), dock = bridge.dock
        bridge.heard(["word": "show"])
        bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
        func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
        let names = try XCTUnwrap(all(dock).first { $0 is BoxNames }), stop = try XCTUnwrap(all(dock).first { $0 is BoxStop })
        var wide: [CGFloat] = []
        for there in [false, true, false] {
            bridge.heard(state(short: "Opus 5.5", stop: there))
            RunLoop.main.run(until: Date().addingTimeInterval(0.8))
            box.layoutIfNeeded()
            XCTAssertEqual(stop.isHidden, !there)
            if there { XCTAssertLessThan(names.frame.maxX, stop.frame.minX) } else { XCTAssertEqual(names.frame.maxX, stop.frame.maxX, accuracy: 0.5) }
            wide.append(names.frame.width)
        }
        XCTAssertEqual(wide[0], wide[2])
        XCTAssertEqual(wide[0] - wide[1], 52, accuracy: 0.5)
    }

    /// While Fire listens its wave is there, at the Mac's own width where that fits: in the middle of an empty box, and under
    /// words on a line of its own with Send, the words over the whole width. No piece lies on another.
    func testTheWaveHasItsOwnLineUnderWords() throws {
        func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
        for (width, mode) in [(375.0, "dictation"), (428, "dictation"), (428, "conversation")] {
            let (box, bridge) = box(), dock = bridge.dock
            box.frame.size.width = width
            bridge.heard(["word": "show"])
            bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "", "caret": [0, 0]])
            stands(bridge, foot: 30, left: 0, width: width)
            var said = state(stop: false)
            said["orb"] = ["mode": mode, "state": "listening", "name": "Listening", "on": true, "slash": false, "transcribing": false]
            bridge.heard(said)
            let wave = try XCTUnwrap(all(dock).first { $0 is BoxWave }), field = try XCTUnwrap(all(dock).first { $0 is BoxField })
            let send = try XCTUnwrap(all(dock).first { $0.accessibilityIdentifier == "box.send" }), plate = try XCTUnwrap(wave.superview)
            for text in ["", "a line", String(repeating: "many words over many lines ", count: 30)] {
                dock.write(text, caret: nil, takes: true)
                RunLoop.main.run(until: Date().addingTimeInterval(0.02))
                box.layoutIfNeeded()
                XCTAssertFalse(wave.isHidden, "\(width) \(mode)")
                XCTAssertLessThanOrEqual(wave.frame.width, FireLook.Wave.width)
                XCTAssertGreaterThanOrEqual(wave.frame.minX, 0)
                XCTAssertEqual(wave.frame.maxY, plate.bounds.height - 12, accuracy: 0.5, "over the meter")
                if text.isEmpty {
                    XCTAssertTrue(send.isHidden)
                    XCTAssertEqual(wave.frame.midX, plate.bounds.midX, accuracy: 0.5)
                } else {
                    XCTAssertLessThan(wave.frame.maxX, send.frame.minX)
                    let words = field.convert(field.bounds, to: plate)
                    XCTAssertEqual(words.width, plate.bounds.width, accuracy: 0.5)
                    XCTAssertLessThanOrEqual(words.maxY, send.frame.minY + 2)
                }
            }
            if width == 428 { XCTAssertEqual(wave.frame.width, FireLook.Wave.width, "as on the Mac") }
        }
    }

    /// A lone "…" says nothing: beside "Stop audio" the model's name is whole in its short form, or not there.
    func testWhileAReplyIsReadTheRoomIsForStopAudio() throws {
        let names = BoxNames(), buttons = names.contentView.subviews.compactMap { $0 as? UIButton }
        let said = try XCTUnwrap(BoxWord.State(body: state(quiet: true)))
        names.set(model: said.model, voice: said.voice, quiet: true)
        for room in stride(from: CGFloat(60), through: 300, by: 4) {
            names.fit(room)
            names.frame = CGRect(x: 0, y: 0, width: room, height: 44)
            names.layoutIfNeeded()
            XCTAssertFalse(buttons[1].isHidden, "\(room)")
            if buttons[0].isHidden { XCTAssertEqual(buttons[1].frame.width, room, "\(room): all of it") }
            else { XCTAssertGreaterThanOrEqual(buttons[0].frame.width, names.wide.model, "\(room): whole") }
        }
        XCTAssertFalse(buttons[0].isHidden, "both, where both fit")
        names.fit(104)
        XCTAssertTrue(buttons[0].isHidden, "an iPhone's room")
    }

    /// What the page has over the box is never under the fade, and no letters are read behind the field's.
    func testTheFadeBeginsAtTheBox() {
        let fade = BoxFade()
        XCTAssertEqual(fade.ground(-1), 0)
        XCTAssertEqual(fade.ground(0), 0)
        XCTAssertLessThan(fade.ground(24), 0.4)
        XCTAssertGreaterThan(fade.ground(64), 0.9)
        fade.low = true
        XCTAssertGreaterThan(fade.ground(0), 0.9, "on from the ground over the box")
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
        let left = app  // an app that stopped throws nothing away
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

        var screen: BoxTrial? = start()
        screen?.box(true)
        screen = nil
        XCTAssertFalse(start().failed, "its screen was thrown away, and the app kept running")
        withExtendedLifetime(left) {}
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
    /// Nothing of Fire's waits for it; one question of iOS's own is left.
    func testTheFieldNeverWaitsForThePasteboard() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene), field = BoxField()
        window.rootViewController = UIViewController()
        window.rootViewController?.view.addSubview(field)
        field.frame = CGRect(x: 20, y: 200, width: 300, height: 44)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        try Asked.watching {
            if #available(iOS 18.0, *) { XCTAssertFalse(field.supportsAdaptiveImageGlyph) }
            XCTAssertEqual(Asked.names, [], "for the getter, the road of every hang that was reported")
            XCTAssertTrue(field.becomeFirstResponder())
            RunLoop.main.run(until: Date().addingTimeInterval(1))
            // UIKit's second question, as of any app's field: one picture pinned as the keyboard comes up, and nobody who
            // takes it, so there are no stickers.
            XCTAssertEqual(Set(Asked.names).subtracting(["pin"]), [], "nothing of Fire's asks as it takes the keyboard")
            XCTAssertNil(field.target(forAction: #selector(UIResponder.paste(_:)), withSender: nil))
            XCTAssertTrue(field.target(forAction: #selector(UIResponder.paste(_:)), withSender: UICommand(title: "", action: #selector(UIResponder.paste(_:)))) as? BoxField === field)
            Asked.names = []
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
        bridge.heard(["word": "level", "wave": [16.0, 12.5, 20.0], "part": 1.0, "long": 0.5, "shade": 0.8, "ink": "rgb(255, 0, 0)"])
        XCTAssertEqual(bridge.dock.heard, .init(points: [16, 12.5, 20], part: 1, long: 0.5, shade: 0.8, ink: UIColor(red: 1, green: 0, blue: 0, alpha: 1)))
        bridge.heard(["word": "level", "wave": [16.0, 12.5, 20.0], "part": 1.0, "long": 70.0, "ink": NSNull()])
        XCTAssertEqual(bridge.dock.heard.long, 1)
        XCTAssertNil(bridge.dock.heard.ink)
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
