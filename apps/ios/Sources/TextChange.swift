import Foundation

/// A change to a message's text, small enough to cross another one on its way: what the page has in
/// packages/composer-voice/src/native-box/text-change.ts, and held to the same cases (text-change.cases.json).
/// From the first character to the last: kept, taken away, or put in. Characters are UTF-16 units.
struct TextChange: Equatable {
    enum Step: Equatable {
        case keep(Int)
        case drop(Int)
        case put(String)
    }

    struct Mismatch: Error {}

    private(set) var steps: [Step] = []

    /// Joined to a like step before it. Words put in stand before characters taken away at the same place.
    mutating func add(_ step: Step) {
        switch (step, steps.last) {
        case (.keep(0), _), (.drop(0), _), (.put(""), _): return
        case let (.keep(more), .keep(some)): steps[steps.count - 1] = .keep(some + more)
        case let (.drop(more), .drop(some)): steps[steps.count - 1] = .drop(some + more)
        case let (.put(more), .put(some)): steps[steps.count - 1] = .put(some + more)
        case let (.put(more), .drop):
            if steps.count > 1, case let .put(some) = steps[steps.count - 2] {
                steps[steps.count - 2] = .put(some + more)
            } else {
                steps.insert(step, at: steps.count - 1)
            }
        default: steps.append(step)
        }
    }

    /// How long a text it changes is.
    var lengthBefore: Int {
        steps.reduce(0) { sum, step in
            switch step {
            case let .keep(some), let .drop(some): sum + some
            case .put: sum
            }
        }
    }

    func applied(to text: String) throws -> String {
        let before = text as NSString
        guard lengthBefore == before.length else { throw Mismatch() }
        let after = NSMutableString()
        var at = 0
        for step in steps {
            switch step {
            case let .keep(some):
                after.append(before.substring(with: NSRange(location: at, length: some)))
                at += some
            case let .drop(some): at += some
            case let .put(words): after.append(words)
            }
        }
        return after as String
    }

    /// What made `after` of `before`, as one place. `caret`: where typing ended in `after`, which says which of two
    /// equal letters was typed. Never between the two halves of one character.
    static func between(_ before: String, _ after: String, caret: Int? = nil) -> TextChange {
        let old = Array(before.utf16), new = Array(after.utf16)
        var change = TextChange()
        if old == new {
            change.add(.keep(old.count))
            return change
        }
        let most = min(old.count, new.count)
        var end = 0
        let endMost = min(most, max(0, new.count - (caret ?? new.count)))
        while end < endMost, old[old.count - 1 - end] == new[new.count - 1 - end] { end += 1 }
        var start = 0
        while start < most - end, old[start] == new[start] { start += 1 }
        while end < most - start, old[old.count - 1 - end] == new[new.count - 1 - end] { end += 1 }
        if start > 0, UTF16.isLeadSurrogate(old[start - 1]) { start -= 1 }
        if end > 0, UTF16.isTrailSurrogate(old[old.count - end]) { end -= 1 }
        change.add(.keep(start))
        change.add(.put(String(decoding: new[start ..< new.count - end], as: UTF16.self)))
        change.add(.drop(old.count - start - end))
        change.add(.keep(end))
        return change
    }

    /// Two changes of the same text, each made to follow the other. At one place the first one's words come first.
    static func cross(_ a: TextChange, _ b: TextChange) throws -> (TextChange, TextChange) {
        guard a.lengthBefore == b.lengthBefore else { throw Mismatch() }
        var a2 = TextChange(), b2 = TextChange()
        var left = a.steps[...], right = b.steps[...]
        while !left.isEmpty || !right.isEmpty {
            if case let .put(words) = left.first {
                a2.add(.put(words))
                b2.add(.keep(words.utf16.count))
                left.removeFirst()
                continue
            }
            if case let .put(words) = right.first {
                a2.add(.keep(words.utf16.count))
                b2.add(.put(words))
                right.removeFirst()
                continue
            }
            guard let x = left.popFirst(), let y = right.popFirst() else { throw Mismatch() }
            let some = min(x.count, y.count)
            switch (x, y) {
            case (.keep, .keep):
                a2.add(.keep(some))
                b2.add(.keep(some))
            case (.drop, .keep): a2.add(.drop(some))
            case (.keep, .drop): b2.add(.drop(some))
            default: break
            }
            if let rest = x.less(some) { left = [rest] + left }
            if let rest = y.less(some) { right = [rest] + right }
        }
        return (a2, b2)
    }

    /// Where a place in the text is after this change. Words put in at the place itself go after it, unless `pushed`.
    func moved(_ place: Int, pushed: Bool = false) -> Int {
        var at = 0, moved = place
        for step in steps {
            if at > place { break }
            switch step {
            case let .put(words): if at < place || pushed { moved += words.utf16.count }
            case let .keep(some): at += some
            case let .drop(some):
                moved -= min(place - at, some)
                at += some
            }
        }
        return moved
    }

    // MARK: On the bridge

    /// A positive number keeps, a negative one takes away, a string puts in.
    init() {}

    init?(json: Any?) {
        guard let list = json as? [Any] else { return nil }
        for one in list {
            if let words = one as? String { add(.put(words)) }
            else if let some = one as? Int, abs(some) < 1 << 30 { add(some > 0 ? .keep(some) : .drop(-some)) }
            else { return nil }
        }
    }

    var json: [Any] {
        steps.map { step -> Any in
            switch step {
            case let .keep(some): return some
            case let .drop(some): return -some
            case let .put(words): return words
            }
        }
    }
}

extension TextChange.Step {
    fileprivate var count: Int {
        switch self {
        case let .keep(some), let .drop(some): some
        case let .put(words): words.utf16.count
        }
    }

    fileprivate func less(_ some: Int) -> TextChange.Step? {
        switch self {
        case let .keep(all): all > some ? .keep(all - some) : nil
        case let .drop(all): all > some ? .drop(all - some) : nil
        case .put: nil
        }
    }
}

/// One message's words, held at both ends of the bridge: the page's twin is words-link.ts, which says how it works.
struct WordsLink {
    struct News {
        var n: Int
        var seen: Int
        var change: TextChange?
    }

    private(set) var text: String
    private var mine = 0
    private var theirs = 0
    private var unseen: [(n: Int, change: TextChange)] = []

    init(text: String) { self.text = text }

    /// A change made here. Returns what to tell the page.
    mutating func made(_ change: TextChange) throws -> News {
        text = try change.applied(to: text)
        unseen.append((mine, change))
        mine += 1
        return News(n: mine - 1, seen: theirs, change: change)
    }

    /// News from the page. Returns the change it makes to the text here, or nil. The page's words come first where both
    /// put words in one place.
    mutating func heard(_ news: News) throws -> TextChange? {
        unseen.removeAll { $0.n < news.seen }
        guard var change = news.change else { return nil }
        guard news.n == theirs else { throw TextChange.Mismatch() }
        for i in unseen.indices {
            (change, unseen[i].change) = try TextChange.cross(change, unseen[i].change)
        }
        text = try change.applied(to: text)
        theirs += 1
        return change
    }

    /// Where a range of the page's words is here, behind the letters it hasn't seen. Those typed at its edges are outside it.
    func placed(_ range: NSRange) -> NSRange {
        var start = range.location, end = range.location + range.length
        for (_, change) in unseen { (start, end) = (change.moved(start, pushed: true), change.moved(end)) }
        return NSRange(location: start, length: max(0, end - start))
    }

    /// "I have all of yours", with nothing to add.
    var seen: News { News(n: mine, seen: theirs, change: nil) }
    /// Nothing said here is still on its way.
    var settled: Bool { unseen.isEmpty }
}
