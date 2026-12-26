import AppKit
import JavaScriptCore
import WebKit

/// What this launch shows: one of the eight prints, and the saved Fire theme's colours. Read from the engine's own
/// settings file, so it is known before the engine is up, by the same script on every shell (fire-splash/launch.js).
struct LaunchLook {
    let launch: [String: Any]
    var colours: [String: String]? { launch["colours"] as? [String: String] }

    init(folder: URL, data: URL = ShellContract.support, dark: Bool) {
        func text(_ url: URL) -> String { (try? String(contentsOf: url, encoding: .utf8)) ?? "" }
        let context = JSContext()
        context?.evaluateScript(text(folder.appendingPathComponent("launch.js")))
        let answer = context?.objectForKeyedSubscript("fireLaunch")?.call(withArguments: [
            text(data.appendingPathComponent("state/fire_settings.json")), text(folder.appendingPathComponent("themes.json")),
            text(folder.appendingPathComponent("eight.json")), dark])
        launch = answer?.toDictionary() as? [String: Any] ?? [:]
    }

    /// The theme's light or dark for the system's own buttons, whatever the system is set to.
    var appearance: NSAppearance? { (launch["mode"] as? String).flatMap { NSAppearance(named: $0 == "dark" ? .darkAqua : .aqua) } }

    /// Fire's background, for the moment before the page's first frame.
    var background: NSColor? {
        guard let hex = colours?["background"], hex.count == 7, let value = UInt32(hex.dropFirst(), radix: 16) else { return nil }
        return NSColor(srgbRed: CGFloat(value >> 16) / 255, green: CGFloat(value >> 8 & 255) / 255,
                       blue: CGFloat(value & 255) / 255, alpha: 1)
    }
}

/// The window's top edge while the splash covers the title bar: it moves the window, and a double click does what the
/// system's setting says, as on the bar itself.
private final class LaunchGrip: NSView {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        guard event.clickCount == 2 else { window?.performDrag(with: event); return }
        switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
        case "None": break
        case "Minimize": window?.performMiniaturize(nil)
        default: window?.performZoom(nil)
        }
    }
}

/// The launch screen's view. It puts the buttons under the splash's line, in the mark's column, and hears the system
/// change between light and dark.
private final class LaunchLayer: NSView {
    weak var controls: NSStackView?
    let grip = LaunchGrip()
    var changed: () -> Void = { }
    var room: (CGFloat) -> Void = { _ in }
    var resized: () -> Void = { }
    private var lastRoom: CGFloat = 0

    override func layout() {
        super.layout()
        resized()
        let bar = window.map { $0.frame.height - $0.contentLayoutRect.height } ?? 0
        grip.frame = NSRect(x: 0, y: bounds.height - bar, width: bounds.width, height: bar)
        guard let controls else { return }
        // fire-splash/index.html's layout: the print flush right, or above the mark in a narrow window.
        let wide = bounds.width * 10 >= bounds.height * 11
        let column = wide ? bounds.width - bounds.height * 2 / 3 : bounds.width
        controls.orientation = .horizontal
        if controls.fittingSize.width > column - 32 { controls.orientation = .vertical }
        let size = controls.fittingSize
        let foot = max(16, bounds.height * (wide ? 0.05 : 0.025))
        controls.frame = NSRect(x: ((column - size.width) / 2).rounded(), y: foot.rounded(), width: size.width, height: size.height)
        let needed = controls.isHidden ? 0 : size.height + 16
        if needed != lastRoom { lastRoom = needed; room(needed) }
    }
    override func viewDidChangeEffectiveAppearance() { super.viewDidChangeEffectiveAppearance(); changed() }
}

/// Fire's bundled splash stays over the door until the door has rendered. Its one plain line, and the bar while a
/// download or setup counts, are drawn by the splash page itself (FireSplash.progress, in the splash's own type and
/// the theme's colours); buttons appear only when retrying by itself doesn't help. It runs to the window's top edge:
/// meanwhile the title bar shows nothing but the window's own three buttons.
final class LaunchScreen: NSObject, WKNavigationDelegate {
    private let window: NSWindow
    private let host: EngineHost
    private let splash = WKWebView()
    private let controls = NSStackView()
    private var goBack: NSButton!
    private let layer = LaunchLayer()
    private let folder = Bundle.main.url(forResource: "fire-splash", withExtension: nil)
    private var room: CGFloat = 0
    private var wasDark = false
    private var generation = 0
    /// What the splash shows: the line, and the share done while something counts.
    private var shown: (line: String, share: Double?) = ("", nil)

    init(window: NSWindow, host: EngineHost) {
        self.window = window
        self.host = host
        super.init()
        splash.setValue(false, forKey: "drawsBackground")
        splash.navigationDelegate = self
        layer.addSubview(splash)
        splash.autoresizingMask = [.width, .height]
        controls.orientation = .horizontal
        controls.spacing = 10
        for (title, selector, id) in [("Try again", #selector(retry), "launch.retry"),
                                      ("Use the previous version", #selector(previous), "launch.previous"),
                                      ("Copy details", #selector(copyDetails), "launch.copy"),
                                      ("Show the logs", #selector(logs), "launch.logs")] {
            let button = NSButton(title: title, target: self, action: selector)
            button.setAccessibilityIdentifier(id)
            if selector == #selector(previous) { goBack = button }
            controls.addArrangedSubview(button)
        }
        layer.addSubview(layer.grip)
        layer.addSubview(controls)
        layer.wantsLayer = true
        layer.controls = controls
        layer.room = { [weak self] height in self?.room = height; self?.render() }
        layer.changed = { [weak self] in self?.recolour() }
        layer.resized = { [weak self] in self?.settle() }
    }

    private var dark: Bool { NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua }
    /// The system changed between light and dark while the splash is up.
    private func recolour() {
        guard layer.layer?.backgroundColor != nil, dark != wasDark, let folder else { return }
        wasDark = dark
        let look = LaunchLook(folder: folder, dark: dark)
        guard let colours = look.colours else { return }
        dress(look)
        splash.callAsyncJavaScript("window.FireSplash && FireSplash.colours(colours)", arguments: ["colours": colours],
                                   in: nil, in: .page, completionHandler: nil)
    }

    private func dress(_ look: LaunchLook) {
        layer.layer?.backgroundColor = look.background?.cgColor
        controls.appearance = look.appearance
        windowButtons(look.appearance)
    }
    private var buttons: [NSButton] {
        [.closeButton, .miniaturizeButton, .zoomButton].compactMap { window.standardWindowButton($0) }
    }
    private func windowButtons(_ appearance: NSAppearance?) { for button in buttons { button.appearance = appearance } }
    /// Where the window's buttons are, for the ground the page puts under them, from the splash's top left. None in
    /// full screen, where the system keeps them out of sight.
    private var lights: [String: CGFloat]? {
        guard !window.styleMask.contains(.fullScreen), let first = buttons.first else { return nil }
        let all = buttons.reduce(first.convert(first.bounds, to: nil)) { $0.union($1.convert($1.bounds, to: nil)) }.insetBy(dx: -5, dy: -5)
        return ["left": all.minX, "top": window.frame.height - all.maxY, "width": all.width, "height": all.height]
    }

    /// The splash takes the title bar's place, or gives it back as it was. The window keeps its frame, and the page
    /// beneath keeps its own: it fills the window below the bar all along, so nothing moves when the bar returns.
    private func coverBar(_ cover: Bool) {
        guard let content = window.contentView else { return }
        let frame = window.frame  // AppKit would keep the content's size instead
        content.autoresizesSubviews = false
        if cover { window.styleMask.insert(.fullSizeContentView) } else { window.styleMask.remove(.fullSizeContentView) }
        if window.frame != frame { window.setFrame(frame, display: false) }
        content.autoresizesSubviews = true
        window.titlebarAppearsTransparent = cover
        window.titleVisibility = cover ? .hidden : .visible
        // The HUD button's view only: the bar keeps its height.
        for accessory in window.titlebarAccessoryViewControllers { accessory.view.isHidden = cover }
        if !cover { windowButtons(nil) }
        settle()
    }
    private func settle() {
        guard let content = window.contentView else { return }
        let below = content.convert(window.contentLayoutRect, from: nil)
        for view in content.subviews where view !== layer && view.frame != below { view.frame = below }
    }

    func show(_ line: String, failed: Bool, share: Double? = nil) {
        generation += 1
        guard let content = window.contentView else { return }
        if layer.superview == nil || !controls.isHidden {
            coverBar(true)
            layer.frame = content.bounds
            layer.autoresizingMask = [.width, .height]
            splash.frame = layer.bounds
            if let folder {
                wasDark = dark
                let look = LaunchLook(folder: folder, dark: wasDark)
                dress(look)
                let scripts = splash.configuration.userContentController
                scripts.removeAllUserScripts()
                var launch = look.launch
                launch["lights"] = lights
                if let json = try? JSONSerialization.data(withJSONObject: launch) {
                    scripts.addUserScript(WKUserScript(source: "window.FIRE_LAUNCH = " + String(decoding: json, as: UTF8.self),
                                                       injectionTime: .atDocumentStart, forMainFrameOnly: true))
                }
                splash.loadFileURL(folder.appendingPathComponent("index.html"), allowingReadAccessTo: folder)
            }
            content.addSubview(layer)
        }
        // A line keeps its share until a larger one arrives; a new line starts its own count.
        let same = line == shown.line
        let counted = share.map { min(max($0, 0), 1) }
        shown = (line, counted.map { same ? max(shown.share ?? 0, $0) : $0 } ?? (same ? shown.share : nil))
        render()
        controls.isHidden = !failed
        goBack.isHidden = !host.canGoBack
        layer.needsLayout = true
    }
    private func render() {
        splash.callAsyncJavaScript("if (window.FireSplash) { FireSplash.room(room); FireSplash.progress(line, share) }",
                                   arguments: ["line": shown.line, "share": shown.share.map { $0 as Any } ?? NSNull(), "room": room],
                                   in: nil, in: .page, completionHandler: nil)
    }
    /// The splash page loads after the first line was sent: it gets the line now.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { render() }
    func dismiss() {
        let epoch = generation
        layer.layer?.backgroundColor = nil  // the page alone covers the door now, and fades
        splash.callAsyncJavaScript("await new Promise(resolve => window.FireSplash ? FireSplash.dismiss(resolve) : resolve())",
                                   arguments: [:], in: nil, in: .page) { [weak self] _ in
            guard let self, self.generation == epoch else { return }
            self.layer.removeFromSuperview()
            self.coverBar(false)
            self.shown = ("", nil)
        }
    }
    @objc private func retry() { host.start() }
    @objc private func previous() { host.usePreviousByHand() }
    /// The line, the machine's own words, and which Fire and system: for whoever has to find out why.
    @objc private func copyDetails() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(host.details(shown.line), forType: .string)
    }
    @objc private func logs() { NSWorkspace.shared.open(ShellContract.logs) }
}
