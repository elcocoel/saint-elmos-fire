import UIKit

/// Which keys of a real keyboard are Fire's while the box has it (packages/composer-voice/src/native-box/app-keys.ts):
/// its shortcuts as the user has set them, and the arrows, Tab and Escape while a list of the page's is open. All others
/// are the text's, among them those every app has for text: copy, paste, undo, and moving by word or line.
struct BoxKeys: Equatable {
    var chords: Set<String> = [], list = false

    init() {}

    init?(body: [String: Any]) {
        guard let chords = body["chords"] as? [String], chords.count <= 600, let list = body["list"] as? Bool else { return nil }
        (self.chords, self.list) = (Set(chords), list)
    }

    @MainActor func takes(_ key: UIKey) -> Bool { key.code.map { takes($0, key.modifierFlags) } ?? false }

    /// The same shortcuts as iPadOS asks for them: it keeps a few for its own menus (⌘F, ⌘E, ⌘P) unless the field wants
    /// them first, and then no press of the key is heard.
    @MainActor func commands(_ action: Selector) -> [UIKeyCommand] {
        let named = chords.compactMap { chord -> (Key, String)? in
            let parts = chord.split(separator: "+").map(String.init)
            guard let code = parts.last, let input = Self.input(code) else { return nil }
            let flags = Self.names.reduce(into: UIKeyModifierFlags()) { if parts.dropLast().contains($1.1) { $0.insert($1.0) } }
            return takes(code, flags) ? (Key(code: code, name: input, flags: flags), input) : nil
        }
        return (named + [(Key(code: "Escape", name: "Escape", flags: []), UIKeyCommand.inputEscape)]).map { key, input in
            let command = UIKeyCommand(action: action, input: input, modifierFlags: key.flags, propertyList: [key.code, key.name])
            command.wantsPriorityOverSystemBehavior = true
            return command
        }
    }

    /// What such a key writes by itself.
    private static func input(_ code: String) -> String? {
        if code.count == 4, code.hasPrefix("Key") { return code.suffix(1).lowercased() }
        if code.count == 6, code.hasPrefix("Digit") { return String(code.suffix(1)) }
        return ["Comma": ",", "Period": ".", "Slash": "/", "BracketLeft": "[", "BracketRight": "]", "Minus": "-", "Equal": "="][code]
    }

    /// A key for the page, by the web's names.
    struct Key: Equatable {
        var code: String, name: String, flags: UIKeyModifierFlags

        init(code: String, name: String, flags: UIKeyModifierFlags) { (self.code, self.name, self.flags) = (code, name, flags.intersection(.chord)) }

        @MainActor init?(_ key: UIKey) {
            guard let code = key.code else { return nil }
            self.init(code: code, name: key.name, flags: key.modifierFlags)
        }

        @MainActor init?(_ command: UIKeyCommand) {
            guard let said = command.propertyList as? [String], said.count == 2 else { return nil }
            self.init(code: said[0], name: said[1], flags: command.modifierFlags)
        }
    }

    func takes(_ code: String, _ flags: UIKeyModifierFlags) -> Bool {
        let held = flags.intersection(.chord)
        // Tab writes nothing: on a line of a list it moves the line in or out. Escape closes what is open.
        if code == "Escape" || code == "Tab", held.subtracting(.shift).isEmpty { return true }
        if held.isEmpty { return list && ["ArrowUp", "ArrowDown"].contains(code) }
        if held == .command || held == [.command, .shift], ["KeyA", "KeyC", "KeyV", "KeyX", "KeyZ"].contains(code) { return false }
        return chords.contains(Self.chord(code, held))
    }

    private static let names: [(UIKeyModifierFlags, String)] = [(.control, "Ctrl"), (.alternate, "Alt"), (.shift, "Shift"), (.command, "Meta")]

    /// As the page writes it (packages/ui/src/shortcuts.ts, canonical).
    static func chord(_ code: String, _ flags: UIKeyModifierFlags) -> String {
        (names.filter { flags.contains($0.0) }.map(\.1) + [code]).joined(separator: "+")
    }
}

extension UIKeyModifierFlags {
    static let chord: UIKeyModifierFlags = [.command, .control, .alternate, .shift]
}

extension UIKey {
    /// The key's place on the keyboard, by the web's name for it (KeyboardEvent.code).
    var code: String? { Self.codes[keyCode] }

    /// What the web calls it (KeyboardEvent.key).
    var name: String {
        guard let code else { return characters }
        return Self.named.contains(code) ? code : modifierFlags.intersection([.command, .control]).isEmpty ? characters : charactersIgnoringModifiers
    }

    private static let named: Set<String> = ["Enter", "Escape", "Backspace", "Tab", "Delete", "Home", "End", "PageUp", "PageDown",
                                             "ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"]

    private static let codes: [UIKeyboardHIDUsage: String] = {
        var codes: [UIKeyboardHIDUsage: String] = [
            .keyboardReturnOrEnter: "Enter", .keyboardEscape: "Escape", .keyboardDeleteOrBackspace: "Backspace", .keyboardTab: "Tab",
            .keyboardSpacebar: "Space", .keyboardHyphen: "Minus", .keyboardEqualSign: "Equal", .keyboardOpenBracket: "BracketLeft",
            .keyboardCloseBracket: "BracketRight", .keyboardBackslash: "Backslash", .keyboardSemicolon: "Semicolon",
            .keyboardQuote: "Quote", .keyboardGraveAccentAndTilde: "Backquote", .keyboardComma: "Comma", .keyboardPeriod: "Period",
            .keyboardSlash: "Slash", .keyboardDeleteForward: "Delete", .keyboardHome: "Home", .keyboardEnd: "End",
            .keyboardPageUp: "PageUp", .keyboardPageDown: "PageDown", .keyboardRightArrow: "ArrowRight",
            .keyboardLeftArrow: "ArrowLeft", .keyboardDownArrow: "ArrowDown", .keyboardUpArrow: "ArrowUp", .keyboard0: "Digit0",
            .keypadPlus: "NumpadAdd", .keypadHyphen: "NumpadSubtract", .keypadEnter: "NumpadEnter", .keypad0: "Numpad0",
        ]
        // The usages stand in a row: the letters from 4, the digits from 30, F1 from 58.
        for (i, letter) in "ABCDEFGHIJKLMNOPQRSTUVWXYZ".enumerated() { codes[.init(rawValue: 4 + i)!] = "Key\(letter)" }
        for i in 1...9 { codes[.init(rawValue: 29 + i)!] = "Digit\(i)" }
        for i in 1...12 { codes[.init(rawValue: 57 + i)!] = "F\(i)" }
        return codes
    }()
}
