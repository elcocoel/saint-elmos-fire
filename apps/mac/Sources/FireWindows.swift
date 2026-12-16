import Foundation
import CoreGraphics

/// Fire's windows as data, after Orca 1.4.310's window list: the main window is "main", number 1, and keeps its
/// frame through AppKit's autosave; each window New Window opens gets a key of its own (a UUID) and the lowest free
/// number from 2, and both stay with it across launches. The page reads them from `fireShell.window`. A window the
/// user closes leaves the list; the list as it stands at quit is what the next launch reopens, each window at its
/// saved frame while that frame is still on a screen, otherwise cascaded from the main window.
struct FireWindows: Equatable {
    struct Window: Codable, Equatable {
        var key: String
        var number: Int
        /// AppKit's frame, [x, y, width, height]; the last one outside full screen.
        var frame: [Double]?
        var fullScreen: Bool?
    }
    struct Saved: Codable, Equatable {
        var version = 1
        var windows: [Window]
    }
    struct Entry: Equatable {
        let key: String
        let number: Int
        let title: String
        let focused: Bool
    }

    static let mainKey = "main"
    static let file = "windows.json"
    /// Every Fire window counted, the main one too: a page asking for windows in a loop stops here.
    static let limit = 12
    static let minimum = CGSize(width: 480, height: 360)
    /// How far a new window steps right and down from the one it opens from (Orca's cascade).
    static let cascadeStep: CGFloat = 28

    /// The windows besides the main one, in the order they opened.
    private(set) var windows: [Window] = []

    init() {}

    /// A saved list, cleaned: unknown versions, bad keys, repeated keys or numbers and anything past the limit are
    /// dropped, and frames that aren't four finite numbers at least the minimum size are forgotten.
    init(restoring saved: Saved?) {
        guard let saved, saved.version == 1 else { return }
        var keys = Set<String>(), numbers = Set<Int>()
        for var window in saved.windows where Self.validKey(window.key) && window.number >= 2 && window.number <= 99 {
            guard keys.insert(window.key).inserted, numbers.insert(window.number).inserted else { continue }
            if let frame = window.frame, Self.rect(frame) == nil { window.frame = nil }
            if window.fullScreen != true { window.fullScreen = nil }
            windows.append(window)
            if windows.count == Self.limit - 1 { break }
        }
    }

    var saved: Saved { Saved(windows: windows) }

    static func title(number: Int) -> String { number <= 1 ? "Fire" : "Fire \(number)" }

    /// A window key: 1 to 64 letters, digits and dashes, never "main" (the main window's own).
    static func validKey(_ key: String) -> Bool {
        key != mainKey && (1...64).contains(key.count)
            && key.unicodeScalars.allSatisfy { CharacterSet.alphanumerics.contains($0) && $0.isASCII || $0 == "-" }
    }

    var canOpen: Bool { windows.count < Self.limit - 1 }

    func window(_ key: String) -> Window? { windows.first { $0.key == key } }

    /// A new window: its key and the lowest number from 2 no open window has.
    mutating func open(key: String = UUID().uuidString.lowercased(), frame: CGRect? = nil) -> Window? {
        guard canOpen, Self.validKey(key), window(key) == nil else { return nil }
        let taken = Set(windows.map(\.number))
        let number = (2...).first { !taken.contains($0) }!
        let window = Window(key: key, number: number, frame: frame.map(Self.numbers), fullScreen: nil)
        windows.append(window)
        return window
    }

    /// The user closed it: it leaves the list and won't come back at the next launch.
    mutating func close(_ key: String) { windows.removeAll { $0.key == key } }

    /// Where the window is now. In full screen only the flag changes: the frame to come back to is the one before.
    mutating func place(_ key: String, frame: CGRect, fullScreen: Bool) {
        guard let index = windows.firstIndex(where: { $0.key == key }) else { return }
        windows[index].fullScreen = fullScreen ? true : nil
        if !fullScreen, Self.rect(Self.numbers(frame)) != nil { windows[index].frame = Self.numbers(frame) }
    }

    /// The Window menu's list: the main window, then the others by number, the focused one marked.
    func entries(focused: String?) -> [Entry] {
        [Entry(key: Self.mainKey, number: 1, title: Self.title(number: 1), focused: focused == Self.mainKey)]
            + windows.sorted { $0.number < $1.number }.map {
                Entry(key: $0.key, number: $0.number, title: Self.title(number: $0.number), focused: focused == $0.key)
            }
    }

    /// A saved frame worth reopening at: at least the minimum size, and overlapping some screen's visible area by at
    /// least half the minimum each way, so a display that is gone never strands a window off screen (Orca's rule).
    static func restoredFrame(_ saved: [Double]?, screens: [CGRect]) -> CGRect? {
        guard let saved, let frame = rect(saved) else { return nil }
        let visible = screens.contains { area in
            let overlap = frame.intersection(area)
            return !overlap.isNull && overlap.width >= minimum.width / 2 && overlap.height >= minimum.height / 2
        }
        return visible ? frame : nil
    }

    /// A new window's frame: the size of the window it opens from, a step right and down, kept inside the area.
    static func cascade(from source: CGRect, area: CGRect?) -> CGRect {
        var width = max(minimum.width, source.width), height = max(minimum.height, source.height)
        var x = source.minX + cascadeStep, y = source.maxY - cascadeStep - height
        if let area, area.width > 0, area.height > 0 {
            width = min(width, max(minimum.width, area.width))
            height = min(height, max(minimum.height, area.height))
            x = max(area.minX, min(x, area.maxX - width))
            y = max(area.minY, min(y, area.maxY - height))
        }
        return CGRect(x: x.rounded(), y: y.rounded(), width: width.rounded(), height: height.rounded())
    }

    static func numbers(_ rect: CGRect) -> [Double] {
        [Double(rect.minX), Double(rect.minY), Double(rect.width), Double(rect.height)]
    }

    static func rect(_ numbers: [Double]) -> CGRect? {
        guard numbers.count == 4, numbers.allSatisfy(\.isFinite),
              numbers[2] >= Double(minimum.width), numbers[3] >= Double(minimum.height) else { return nil }
        return CGRect(x: numbers[0], y: numbers[1], width: numbers[2], height: numbers[3])
    }
}
