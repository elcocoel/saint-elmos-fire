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

    /// The themes as the page says them: what is read stands at 4.5 to 1, what is only seen at 3.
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
