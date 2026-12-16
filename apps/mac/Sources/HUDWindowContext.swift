import AppKit
import CoreGraphics

struct DesktopWindow {
    let owner: String
    let title: String
    let pid: Int32
    let id: Int
    let bounds: CGRect

    // Core Graphics lists on-screen windows in front-to-back order using top-left coordinates.
    static func enumerate(titles: Bool) -> [Self]? {
        guard let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
        return rows.compactMap { row in
            guard let level = row[kCGWindowLayer as String] as? Int,
                  let pid = row[kCGWindowOwnerPID as String] as? Int32,
                  level == 0 || pid == ProcessInfo.processInfo.processIdentifier,
                  let id = row[kCGWindowNumber as String] as? Int,
                  let values = row[kCGWindowBounds as String] as? NSDictionary,
                  let bounds = CGRect(dictionaryRepresentation: values) else { return nil }
            return Self(owner: row[kCGWindowOwnerName as String] as? String ?? "",
                        title: titles ? row[kCGWindowName as String] as? String ?? "" : "",
                        pid: pid, id: id, bounds: bounds)
        }
    }

    static func frontToBack(below ownBounds: CGRect, in windows: [Self], pid: Int32) -> (below: Self?, frontmost: Self?) {
        let front = windows.first { $0.pid != pid }
        let start = windows.firstIndex { $0.pid == pid }.map { $0 + 1 } ?? 0
        let below = windows.dropFirst(start).first { $0.pid != pid && !$0.bounds.intersection(ownBounds).isEmpty }
        return (below, front)
    }

    static func readBelow(_ bounds: CGRect) -> [String: Any] {
        let titles = CGPreflightScreenCaptureAccess()
        guard let windows = enumerate(titles: titles) else {
            return ["platform": "darwin", "error": "Could not enumerate windows on this system."]
        }
        let (below, front) = frontToBack(below: bounds, in: windows, pid: ProcessInfo.processInfo.processIdentifier)
        var result: [String: Any] = ["platform": "darwin", "frontmost": NSNull(), "window": NSNull()]
        if let front { result["frontmost"] = ["app": front.owner, "title": front.title] }
        if let below {
            result["window"] = ["app": below.owner, "title": below.title, "id": below.id,
                                "bounds": ["x": below.bounds.minX, "y": below.bounds.minY,
                                           "width": below.bounds.width, "height": below.bounds.height]]
        }
        if !titles { result["note"] = "Window titles are hidden: macOS reveals other apps’ titles only with the Screen Recording permission, which Fire does not request for this." }
        return result
    }
}

struct FullscreenWatch {
    private(set) var activeApp: String?
    private(set) var failures = 0
    var finished: Bool { failures >= 2 }

    mutating func update(_ windows: [DesktopWindow]?, display: CGRect, pid: Int32) {
        guard !finished else { return }
        guard let windows else {
            failures += 1
            if finished { activeApp = nil }
            return
        }
        failures = 0
        let shell = ["finder", "dock", "windowserver", "window server", "windowmanager"]
        let candidates = windows.lazy.filter {
            $0.pid != pid && !shell.contains($0.owner.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
                && !$0.bounds.isEmpty && !$0.bounds.intersection(display).isEmpty
        }
        func covers(_ window: DesktopWindow) -> Bool {
            let b = window.bounds
            return b.minX <= display.minX + 2 && b.minY <= display.minY + 2
                && b.maxX >= display.maxX - 2 && b.maxY >= display.maxY - 2
        }
        if activeApp != nil {
            activeApp = candidates.first(where: covers)?.owner
        } else if let front = candidates.first, covers(front) {
            activeApp = front.owner
        }
    }
}

/// Serializes asynchronous enumerations, publishes changes and discards replies from a closed panel.
final class FullscreenFeed {
    typealias Enumerate = (@escaping ([DesktopWindow]?) -> Void) -> Void
    private let enumerate: Enumerate
    private let display: () -> CGRect?
    private let pid: Int32
    private let publish: (String?) -> Void
    private(set) var watch = FullscreenWatch()
    private var pending = false
    private var disposed = false
    private var reportedFailure = false
    private var published = false
    private var timer: Timer?

    init(pid: Int32, display: @escaping () -> CGRect?, enumerate: @escaping Enumerate,
         publish: @escaping (String?) -> Void) {
        self.pid = pid
        self.display = display
        self.enumerate = enumerate
        self.publish = publish
    }

    func start() {
        timer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in self?.tick() }
        tick()
    }
    func tick() {
        guard !disposed, !pending else { return }
        pending = true
        enumerate { [weak self] windows in
            guard let self, !self.disposed else { return }
            self.pending = false
            guard let screen = self.display() else { return }
            if windows == nil && !self.reportedFailure {
                self.reportedFailure = true
                NSLog("Could not enumerate on-screen windows for HUD")
            }
            let previous = self.watch.activeApp
            self.watch.update(windows, display: screen, pid: self.pid)
            if !self.published || self.watch.activeApp != previous {
                self.published = true
                self.publish(self.watch.activeApp)
            }
            if self.watch.finished { self.stop() }
        }
    }
    func stop() {
        timer?.invalidate()
        timer = nil
        disposed = true
    }
}
