import AppKit
import Carbon
import WebKit
import UserNotifications
import Sparkle

final class HUDPanel: NSPanel {
    var handleShortcut: (NSEvent) -> Bool = { _ in false }
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        handleShortcut(event) || super.performKeyEquivalent(with: event)
    }
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

final class MacShell: NSObject, NSApplicationDelegate, WKUIDelegate, WKDownloadDelegate, WKNavigationDelegate, WKScriptMessageHandlerWithReply, NSWindowDelegate, UNUserNotificationCenterDelegate {
    let engine: EngineHost
    var payloadUpdates: PayloadUpdates?
    var updateTimer: Timer?
    var sparkle: SPUStandardUpdaterController?
    /// Sparkle downloaded an app update and waits: this installs it and relaunches now (at quit it installs anyway).
    var frameInstall: (() -> Void)?
    /// An app update the user pressed that didn't go through: for the main window's notice, until the user closes it.
    var updateFailed: [String: String]?
    var payloadChecksStarted = false
    var askedSparkleForShell = false
    init(engine: EngineHost = EngineHost()) {
        self.engine = engine
        super.init()
    }
    var doors: [String: URL] = [:]
    var doorWindows: [String: NSWindow] = [:]
    var overlay: LaunchScreen!
    var activity: NSObjectProtocol?
    var micPage: WKWebView?
    var muted = false
    var statusItem: NSStatusItem?
    var rule: WKContentRuleList?
    var engineReady = false
    final class RegisteredKey {
        let id: String
        let ref: EventHotKeyRef
        let code: UInt32
        let flags: UInt32
        weak var page: WKWebView?
        init(id: String, ref: EventHotKeyRef, code: UInt32, flags: UInt32, page: WKWebView?) {
            self.id = id; self.ref = ref; self.code = code; self.flags = flags; self.page = page
        }
    }
    var keys: [UInt32: RegisteredKey] = [:]
    var nextKey: UInt32 = 3
    var pendingLinks: [String] = []
    var pendingFiles: [String] = []
    /// The main page is on screen: the splash is gone.
    var painted = false
    var downloads: [ObjectIdentifier: WKDownload] = [:]
    var downloadFiles: [ObjectIdentifier: (partial: URL, target: URL, replace: Bool)] = [:]
    var wantsFocus = false
    var hudRoute: URL?
    var engineGeneration = 0
    var main: NSWindow!
    /// Every Fire window's style. The main one's own differs while the splash covers its bar (LaunchScreen).
    static let windowStyle: NSWindow.StyleMask = [.titled, .closable, .resizable, .miniaturizable]
    /// The windows New Window opened (FireWindows.swift): each is a page of its own on the same engine page.
    var windowList = FireWindows()
    var extraWindows: [String: NSWindow] = [:]
    var extraPages: [String: WKWebView] = [:]
    var restoredWindows = false
    var fullScreenKeys = Set<String>()
    var windowListTimer: Timer?
    var terminating = false
    /// The Fire window the HUD opened from: it hides while the HUD shows and comes back when it closes.
    weak var hudOpener: WKWebView?
    private var panel: HUDPanel!
    var mainPage: WKWebView!
    var hudPage: WKWebView?
    var hotKey: EventHotKeyRef?
    private var snapHotKey: EventHotKeyRef?
    private var monitor: Timer?
    private var lastCursor: NSPoint?
    private var grab: NSPoint?
    private var saveTimer: Timer?
    private var pendingShow: [((Any?, String?) -> Void)] = []

    private let preferences = HUDPreferences(directory: ShellContract.support)
    private let modifier = HUDModifierMonitor()
    private lazy var settings = HUDSettings(preferences: preferences, monitor: modifier)
    private var gameFeed: FullscreenFeed?
    private var fullscreenApp: String?
    private var fallback: Timer?
    private var closeDeadline: Timer?
    private var closing = false
    private var pendingClose: [((Any?, String?) -> Void)] = []
    private var materialView: NSVisualEffectView?
    private var frostEngaged = false
    private var dark = false
    private var focusAfterReload = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        UNUserNotificationCenter.current().delegate = self
        if AppUpdateRecord.failed(as: ShellContract.version) { updateFailed = ["error": AppUpdateRecord.line] }
        main = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 750),
                        styleMask: Self.windowStyle, backing: .buffered, defer: false)
        main.isReleasedWhenClosed = false
        main.title = "Fire"
        main.setAccessibilityIdentifier("fire.window")
        main.setFrameAutosaveName("Fire")
        let bar = NSMenu()
        let appMenu = NSMenu()
        let showApp = appMenu.addItem(withTitle: "Show Fire", action: #selector(showMain), keyEquivalent: "")
        showApp.target = self
        sparkle = SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: self, userDriverDelegate: self)
        // One item for both updaters: the payload and the app around it.
        let update = appMenu.addItem(withTitle: "Check for Updates…", action: #selector(checkForUpdates(_:)), keyEquivalent: "")
        update.target = self
        update.setAccessibilityIdentifier("updater.checkForUpdates")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide Fire", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
            .keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit Fire", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let appItem = NSMenuItem()
        appItem.submenu = appMenu
        bar.addItem(appItem)
        let edit = NSMenu(title: "Edit")
        for (title, action, key) in [("Undo", "undo:", "z"), ("Redo", "redo:", "Z"), ("Cut", "cut:", "x"), ("Copy", "copy:", "c"),
                                     ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a")] {
            edit.addItem(withTitle: title, action: NSSelectorFromString(action), keyEquivalent: key)
        }
        let editItem = NSMenuItem()
        editItem.submenu = edit
        bar.addItem(editItem)
        let settingsItem = NSMenuItem()
        settingsItem.submenu = settings.menu
        bar.addItem(settingsItem)
        NSApp.mainMenu = bar
        main.tabbingMode = .disallowed
        main.isExcludedFromWindowsMenu = true
        addHUDButton(to: main)
        settings.toggle = { [weak self] in self?.toggle() }
        settings.materialChanged = { [weak self] in self?.applyFrost() }
        modifier.summon = { [weak self] in
            guard let self else { return }
            if self.panel.isVisible { self.panel.makeKeyAndOrderFront(nil) } else { self.show() }
        }
        main.center()
        installMenus()
        overlay = LaunchScreen(window: main, host: engine)
        observeWindows()
        engine.status = { [weak self] line, failed in self?.engineStatus(line, failed: failed) }
        engine.progress = { [weak self] line, share in self?.overlay.show(line, failed: false, share: share) }
        engine.started = { [weak self] origins in self?.engineStarted(origins) }
        makePayloadUpdates()
        engine.start()
        main.makeKeyAndOrderFront(nil)
        panel = HUDPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = false
        panel.acceptsMouseMovedEvents = true
        panel.minSize = NSSize(width: 380, height: 160)
        panel.identifier = NSUserInterfaceItemIdentifier("hud.panel")
        panel.delegate = self
        panel.handleShortcut = { [weak self] event in
            guard let self else { return false }
            let flags = event.modifierFlags.intersection([.command, .control, .option, .shift])
            if self.settings.handlesToggle(event) { self.toggle(); return true }
            if flags == .command && event.charactersIgnoringModifiers?.lowercased() == "w" { self.hide(); return true }
            return false
        }
        settings.start()
        var events = [kEventHotKeyPressed, kEventHotKeyReleased].map { EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32($0)) }
        InstallEventHandler(GetApplicationEventTarget(), { _, event, context in
            guard let event, let context else { return OSStatus(eventNotHandledErr) }
            var key = EventHotKeyID()
            let result = GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                                           nil, MemoryLayout<EventHotKeyID>.size, nil, &key)
            guard result == noErr, key.signature == 0x454C4D4F else { return OSStatus(eventNotHandledErr) }
            let app = Unmanaged<MacShell>.fromOpaque(context).takeUnretainedValue()
            let pressed = GetEventKind(event) == UInt32(kEventHotKeyPressed)
            if key.id == 1 { if pressed { app.toggle() } }
            else if key.id == 2 { if pressed { app.snapToPointer() } }
            else if let key = app.keys[key.id] {
                app.emit("shortcut", ["id": key.id, "pressed": pressed], to: key.page ?? app.mainPage)
            } else { return OSStatus(eventNotHandledErr) }
            return noErr
        }, events.count, &events, Unmanaged.passUnretained(self).toOpaque(), nil)
        let status = RegisterEventHotKey(UInt32(kVK_Space), UInt32(controlKey | optionKey),
                                        EventHotKeyID(signature: 0x454C4D4F, id: 1),
                                        GetApplicationEventTarget(), 0, &hotKey)
        if status != noErr { NSLog("Could not register Control-Option-Space (%d)", status) }
    }

    /// The HUD button in a Fire window's title bar: the HUD opens from that window.
    func addHUDButton(to window: NSWindow) {
        let accessory = NSTitlebarAccessoryViewController()
        let button = NSButton(image: NSImage(systemSymbolName: "rectangle.inset.filled", accessibilityDescription: "Toggle HUD")!,
                              target: self, action: #selector(toggleFromTitleBar(_:)))
        button.setAccessibilityIdentifier("hud.toggle")
        button.bezelStyle = .accessoryBarAction
        button.toolTip = "Toggle HUD"
        button.sizeToFit()
        accessory.view = button
        accessory.layoutAttribute = .right
        window.addTitlebarAccessoryViewController(accessory)
    }

    @objc func showMain() {
        if hudPage != nil { hide(); return }
        main.deminiaturize(nil)
        main.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        showMain()
        return true
    }

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let menu = NSMenu()
        let show = menu.addItem(withTitle: "Show Fire", action: #selector(showMain), keyEquivalent: "")
        show.target = self
        menu.addItem(withTitle: "New Window", action: #selector(newWindow(_:)), keyEquivalent: "").target = self
        return menu
    }

    private func registerSnap() {
        releaseSnap()
        let status = RegisterEventHotKey(UInt32(kVK_ANSI_G), UInt32(cmdKey | shiftKey),
                                        EventHotKeyID(signature: 0x454C4D4F, id: 2),
                                        GetApplicationEventTarget(), 0, &snapHotKey)
        if status != noErr { NSLog("HUD snap shortcut unavailable (%d)", status) }
    }

    private func releaseSnap() {
        if let snapHotKey { UnregisterEventHotKey(snapHotKey) }
        snapHotKey = nil
    }

    private func snapToPointer() {
        guard let web = hudPage, panel.isVisible else { return }
        let cursor = NSEvent.mouseLocation
        let area = NSScreen.screens.first { $0.frame.contains(cursor) }?.visibleFrame ?? panel.frame
        panel.setFrame(HUDGeometry.snappedFrame(cursor: cursor, size: panel.frame.size,
                                                zoom: web.pageZoom, area: area), display: true)
    }

    func applicationWillTerminate(_ notification: Notification) {
        terminating = true
        saveWindowList()
        engine.stop()
        if let activity { ProcessInfo.processInfo.endActivity(activity) }
        for key in keys.values { UnregisterEventHotKey(key.ref) }
        releaseSnap()
        settings.stop()
        if hudPage != nil { saveFrame() }
        if let hotKey { UnregisterEventHotKey(hotKey) }
    }

    func windowWillClose(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        if window === panel { hide() }
        if let key = extraKey(of: window) { windowClosed(key) }
    }

    /// A page for a window. `key` and `number` are the window's (FireWindows): the page reads them from
    /// `fireShell.window`; the HUD's are "hud" and 0. Fire's own windows can open, list, focus and close windows;
    /// notifications, the badge and global shortcuts stay with the main window, so a second window never repeats them.
    func page(hud: Bool, doorOrigin: URL, key: String = FireWindows.mainKey, number: Int = 1) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.mediaTypesRequiringUserActionForPlayback = []
        let controller = config.userContentController
        if let rule { controller.add(rule) }
        var types = Self.capabilities + ["hud.show","hud.hide","hud.toggle","hud.readWindowBelow"]
        if hud {
            types += ["hud.hitTest","hud.beginMove","hud.move","hud.endMove","hud.bounds","hud.reset","hud.cursor","hud.ready","hud.context","hud.frost"]
        } else {
            types.append("voice.background")
            if doorOrigin == doors["fire"] { types += Self.windowCapabilities }
        }
        if key != FireWindows.mainKey { types.removeAll { Self.mainWindowOnly.contains($0) } }
        let capabilities = String(decoding: try! JSONEncoder().encode(types), as: UTF8.self)
        let identity = String(decoding: try! JSONSerialization.data(withJSONObject: ["key": hud ? "hud" : key, "number": hud ? 0 : number]), as: UTF8.self)
        controller.addScriptMessageHandler(self, contentWorld: .page, name: "fire")
        controller.addUserScript(WKUserScript(source: """
            if (location.origin === '\(doorOrigin.absoluteString)') {
              window.fireShell = Object.freeze({
                version: 1, capabilities: \(capabilities), window: Object.freeze(\(identity)),
                send: message => window.webkit.messageHandlers.fire.postMessage(message)
              });
            }
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let view = FireWebView(frame: .zero, configuration: config)
        if hud { view.setValue(false, forKey: "drawsBackground") }
        view.isInspectable = UserDefaults.standard.bool(forKey: "WebInspector")
        view.uiDelegate = self
        view.navigationDelegate = self
        return view
    }

    private func own(_ source: WKSecurityOrigin) -> Bool {
        source.protocol == "http" && source.host == "127.0.0.1" && doors.values.contains { $0.port == source.port }
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(engineReady && own(origin) && frame.isMainFrame && own(frame.securityOrigin) && type == .microphone ? .grant : .deny)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        // A chat visual is an inline sandbox. It never navigates, even to another route on this door.
        if action.targetFrame?.isMainFrame == false {
            decisionHandler(["about:srcdoc", "about:blank"].contains(url.absoluteString) ? .allow : .cancel)
            return
        }
        if action.shouldPerformDownload, url.scheme == "blob", own(action.sourceFrame.securityOrigin) {
            decisionHandler(.download); return
        }
        if owns(url) {
            if action.shouldPerformDownload { decisionHandler(.download); return }
            if action.targetFrame?.isMainFrame == true || action.targetFrame == nil {
                let pageRoute = ["/", "", "/hud"].contains(url.path) || (webView === hudPage && url.path == hudRoute?.path)
                if !pageRoute {
                    decisionHandler(action.navigationType == .linkActivated ? .download : .cancel)
                    return
                }
                if action.targetFrame == nil { webView.load(action.request); decisionHandler(.cancel); return }
            }
            decisionHandler(.allow)
        } else {
            if action.sourceFrame.isMainFrame, own(action.sourceFrame.securityOrigin),
               action.targetFrame == nil || action.targetFrame?.isMainFrame == true { openExternal(url) }
            decisionHandler(.cancel)
        }
    }

    private func initialFrame(restore: Bool = true) -> NSRect {
        let screens = NSScreen.screens
        let mouse = NSEvent.mouseLocation
        let current = screens.first { $0.frame.contains(mouse) } ?? NSScreen.main
        return HUDGeometry.frame(saved: restore ? preferences.read("hud-state.json", as: HUDPreferences.Frame.self)?.appKit(primaryTop: screens.first?.frame.maxY ?? 0) : nil,
                                 screens: screens.map(\.visibleFrame), pointerArea: current?.visibleFrame)
    }

    private func show(chat: String? = nil, profile: String? = nil, focus: Bool = false, routePath: String = "/hud", from opener: WKWebView? = nil) {
        guard engineReady, hudPage == nil, let origin = doors["fire"] else { return }
        let opener = opener.flatMap { firePage($0) ? $0 : nil } ?? keyFirePage ?? mainPage!
        hudOpener = opener
        wantsFocus = focus
        panel.setFrame(initialFrame(), display: false)
        let web = page(hud: true, doorOrigin: origin)
        hudPage = web
        let container = NSView(frame: NSRect(origin: .zero, size: panel.frame.size))
        let frost = NSVisualEffectView(frame: container.bounds)
        frost.state = .active
        frost.blendingMode = .behindWindow
        frost.autoresizingMask = [.width, .height]
        frost.isHidden = true
        materialView = frost
        container.addSubview(frost)
        web.frame = container.bounds
        web.autoresizingMask = [.width, .height]
        container.addSubview(web)
        panel.contentView = container
        startGameFeed()
        opener.evaluateJavaScript("window.__fireDraftAtOpen = localStorage.getItem('fire.drafts.v1')")
        panel.ignoresMouseEvents = true
        var route = URLComponents(url: origin.appendingPathComponent(routePath), resolvingAgainstBaseURL: false)!
        hudRoute = route.url
        if let profile, !profile.isEmpty { route.queryItems = [URLQueryItem(name: "profile", value: profile)] }
        if let chat, !chat.isEmpty { route.fragment = "/" + chat }
        web.load(URLRequest(url: route.url!))
    }

    private func reveal() {
        guard hudPage != nil, !panel.isVisible, !closing else { return }
        fallback?.invalidate()
        panel.orderFrontRegardless()
        if wantsFocus { panel.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true) }
        registerSnap()
        (hudOpener?.window ?? main).orderOut(nil)
        for reply in pendingShow { reply(["visible": true], nil) }
        pendingShow.removeAll()
        // AppKit stops forwarding mouse moves to an ignoring window. Sample the cursor
        // while visible so the page can re-arm controls without an event tap or permission.
        let timer = Timer(timeInterval: 0.060, repeats: true) { [weak self] _ in self?.forwardCursor() }
        RunLoop.main.add(timer, forMode: .common)
        monitor = timer
    }

    private func startGameFeed() {
        fullscreenApp = nil
        gameFeed = FullscreenFeed(pid: ProcessInfo.processInfo.processIdentifier, display: { [weak self] in
            guard let display = self?.panel.screen ?? NSScreen.main,
                  let number = display.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { return nil }
            return CGDisplayBounds(number.uint32Value)
        }, enumerate: { done in
            DispatchQueue.global(qos: .utility).async {
                let windows = DesktopWindow.enumerate(titles: false)
                DispatchQueue.main.async { done(windows) }
            }
        }, publish: { [weak self] name in
            self?.fullscreenApp = name
            self?.pushGame()
        })
        gameFeed?.start()
    }

    private func pushGame() {
        guard let web = hudPage else { return }
        let state: [String: Any] = ["active": fullscreenApp != nil, "app": fullscreenApp ?? ""]
        web.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('fire:hud-game',{detail: state}))",
                                arguments: ["state": state], in: nil, in: .page, completionHandler: nil)
    }

    private func applyFrost() {
        guard let frost = materialView else { return }
        let material = settings.frost(engaged: frostEngaged, dark: dark)
        if let material { frost.material = material }
        frost.isHidden = material == nil
        let enabled = settings.frost(engaged: true, dark: dark) != nil
        hudPage?.evaluateJavaScript("document.documentElement.toggleAttribute('data-hud-glass-enabled', \(enabled))")
    }

    private func forwardCursor() {
        guard let web = hudPage else { return }
        let point = panel.mouseLocationOutsideOfEventStream
        let inside = NSRect(origin: .zero, size: panel.frame.size).contains(point)
        let cursor = inside ? point : nil
        guard cursor != lastCursor else { return }
        lastCursor = cursor
        let detail = inside ? "{x:\(point.x / web.pageZoom),y:\((panel.frame.height - point.y) / web.pageZoom)}" : "null"
        web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('fire:hud-cursor',{detail:\(detail)}))")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if webView === mainPage { didLoadFire() }
        if webView === hudPage {
            fallback?.invalidate()
            if !panel.isVisible {
                fallback = Timer.scheduledTimer(withTimeInterval: 4, repeats: false) { [weak self] _ in self?.reveal() }
            }
            pushGame()
            lastCursor = nil
            forwardCursor()
        } else if focusAfterReload, webView === (hudOpener ?? mainPage) {
            focusAfterReload = false
            focusComposer(in: webView)
        }
        if extraPages.values.contains(where: { $0 === webView }) {
            emit("window.state", state(of: webView), to: webView)
            emitWindows(to: webView)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if let http = response.response as? HTTPURLResponse,
           http.value(forHTTPHeaderField: "Content-Disposition")?.lowercased().hasPrefix("attachment") == true {
            decisionHandler(.download); return
        }
        if webView === hudPage, response.isForMainFrame, let http = response.response as? HTTPURLResponse,
           !(200..<300).contains(http.statusCode) {
            decisionHandler(.cancel)
            hide("HUD page returned HTTP \(http.statusCode)")
        } else { decisionHandler(response.canShowMIMEType ? .allow : .download) }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        navigationFailed(webView, error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        navigationFailed(webView, error)
    }

    private func navigationFailed(_ webView: WKWebView, _ error: Error) {
        let reason = error as NSError
        // Download handoffs and cancelled outside navigations interrupt the original load.
        if reason.domain == NSURLErrorDomain && reason.code == NSURLErrorCancelled { return }
        if reason.domain == "WebKitErrorDomain" && reason.code == 102 { return }
        if webView === hudPage { hide(error.localizedDescription) }
        if webView === mainPage, engineReady { engine.failed(error.localizedDescription) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView === mainPage || extraPages.values.contains(where: { $0 === webView }), engineReady { webView.reload() }
        if webView === hudPage {
            if panel.isVisible { NSLog("HUD renderer terminated") } else { hide("HUD page closed") }
        }
    }

    func hide(_ reason: String? = nil) {
        guard let web = hudPage else { return }
        guard !closing else { return }
        closing = true
        fallback?.invalidate()
        if reason != nil || !panel.isVisible { finishClose(web, reason); return }
        closeDeadline = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: false) { [weak self, weak web] _ in
            if let web { self?.finishClose(web, nil) }
        }
        web.evaluateJavaScript("window.dispatchEvent(new Event('fire:hud-flush'))") { [weak self, weak web] _, _ in
            if let web { self?.finishClose(web, nil) }
        }
    }

    private func focusComposer(in page: WKWebView) {
        page.evaluateJavaScript("""
            (() => {
            window.dispatchEvent(new Event('focus'));
            const focusEditor = () => {
                const editors = [...document.querySelectorAll('.se-composer-textarea')];
                const editor = editors.find(e => !e.disabled && e.offsetWidth);
                if (editor) editor.focus({preventScroll:true});
                return !!editor;
            };
            if (!focusEditor()) {
                const obs = new MutationObserver(() => { if (focusEditor()) obs.disconnect() });
                obs.observe(document.body,{childList:true,subtree:true});
                setTimeout(() => obs.disconnect(), 4000);
            }
            })()
            """)
    }

    private func finishClose(_ web: WKWebView, _ reason: String?) {
        guard hudPage === web else { return }
        closing = false
        closeDeadline?.invalidate()
        gameFeed?.stop()
        gameFeed = nil
        saveTimer?.invalidate()
        materialView = nil
        frostEngaged = false
        releaseSnap()
        pendingShow.forEach { $0(nil, reason ?? "HUD closed before opening") }
        pendingShow.removeAll()
        if let reason { NSLog("%@", reason) }
        monitor?.invalidate()
        monitor = nil
        grab = nil
        lastCursor = nil
        saveFrame()
        panel.orderOut(nil)
        web.stopLoading()
        web.configuration.userContentController.removeScriptMessageHandler(forName: "fire", contentWorld: .page)
        panel.contentView = nil
        hudPage = nil
        // Back to the window the HUD opened from; the main window if that one has closed meanwhile.
        let opener = hudOpener.flatMap { firePage($0) ? $0 : nil } ?? mainPage!
        hudOpener = opener
        let window = opener.window ?? main!
        window.deminiaturize(nil)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        opener.evaluateJavaScript("window.__fireDraftAtOpen !== localStorage.getItem('fire.drafts.v1')") { [weak self, weak opener] changed, _ in
            guard let self, let opener, self.hudPage == nil else { return }
            if changed as? Bool == true {
                self.focusAfterReload = true
                opener.reload()
            } else { self.focusComposer(in: opener) }
        }
        pendingClose.forEach { $0(["visible": false], nil) }
        pendingClose.removeAll()
    }

    @objc fileprivate func toggle() { hudPage == nil ? show() : hide() }
    @objc fileprivate func toggleFromTitleBar(_ sender: NSButton) {
        hudPage == nil ? show(from: pages.first { $0.window === sender.window }) : hide()
    }

    func windowDidMove(_ notification: Notification) { windowMoved(notification) }
    func windowDidResize(_ notification: Notification) { windowMoved(notification) }
    private func windowMoved(_ notification: Notification) {
        if (notification.object as? NSWindow) === panel { scheduleSave() } else { scheduleWindowListSave() }
    }
    private func scheduleSave() {
        saveTimer?.invalidate()
        if hudPage != nil { saveTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: false) { [weak self] _ in self?.saveFrame() } }
    }
    private func saveFrame() {
        guard let top = NSScreen.screens.first?.frame.maxY else { return }
        do { try preferences.write("hud-state.json", HUDPreferences.Frame(panel.frame, primaryTop: top)) }
        catch { NSLog("Saving HUD bounds failed: %@", error.localizedDescription) }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard engineReady, message.frameInfo.isMainFrame, own(message.frameInfo.securityOrigin),
              let command = ShellMessage(message.body) else {
            replyHandler(nil, "Invalid shell message"); return
        }
        let type = command.type, data = command.fields
        if !type.hasPrefix("hud.") { handle(command, page: message.webView, reply: replyHandler); return }
        switch type {
        case "hud.show":
            if closing { replyHandler(nil, "HUD is closing"); return }
            if !panel.isVisible {
                pendingShow.append(replyHandler); show(chat: data["chat"] as? String, profile: data["profile"] as? String, focus: data["focus"] as? Bool ?? false, routePath: data["route"] as? String ?? "/hud", from: message.webView); return
            }
            if data["focus"] as? Bool == true { panel.makeKeyAndOrderFront(nil) }
            if let chat = data["chat"] as? String {
                hudPage?.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('fire:hud-goto',{detail: chat}))",
                                             arguments: ["chat": ["chat": chat, "profile": data["profile"] as Any? ?? NSNull()]], in: nil, in: .page, completionHandler: nil)
            }
            panel.orderFrontRegardless()
        case "hud.readWindowBelow":
            guard let top = NSScreen.screens.first?.frame.maxY else { replyHandler(nil, "Display unavailable"); return }
            let f = panel.isVisible ? panel.frame : (message.webView?.window ?? main).frame
            replyHandler(DesktopWindow.readBelow(CGRect(x: f.minX, y: top - f.maxY, width: f.width, height: f.height)), nil)
            return
        case "hud.hide":
            if hudPage != nil { pendingClose.append(replyHandler); hide(); return }
        case "hud.toggle":
            if hudPage == nil {
                pendingShow.append(replyHandler); show(chat: data["chat"] as? String, profile: data["profile"] as? String, focus: data["focus"] as? Bool ?? false, routePath: data["route"] as? String ?? "/hud", from: message.webView); return
            }
            pendingClose.append(replyHandler); hide(); return
        default:
            guard let web = hudPage, message.webView === web else { replyHandler(nil, "HUD page required"); return }
            let mouse = NSEvent.mouseLocation
            switch type {
            case "hud.ready": reveal(); pushGame()
            case "hud.context": pushGame()
            case "hud.frost":
                frostEngaged = data["engaged"] as? Bool ?? false
                dark = data["dark"] as? Bool ?? false
                if let radius = data["radius"] as? Double, radius.isFinite, radius >= 0 {
                    materialView?.wantsLayer = true
                    materialView?.layer?.cornerRadius = radius * web.pageZoom
                    materialView?.layer?.masksToBounds = true
                }
                applyFrost()
            case "hud.hitTest": panel.ignoresMouseEvents = data["ignore"] as? Bool ?? true
            case "hud.cursor": lastCursor = nil; forwardCursor()
            case "hud.reset": panel.setFrame(initialFrame(restore: false), display: true); saveFrame()
            case "hud.beginMove": grab = NSPoint(x: mouse.x - panel.frame.minX, y: mouse.y - panel.frame.minY)
            case "hud.move":
                if let grab { panel.setFrameOrigin(NSPoint(x: round(mouse.x - grab.x), y: round(mouse.y - grab.y))) }
            case "hud.endMove": grab = nil
            case "hud.bounds":
                guard let b = data["bounds"] as? [String: Double], let x = b["x"], let y = b["y"],
                      let w = b["width"], let h = b["height"], [x,y,w,h].allSatisfy({ $0.isFinite }),
                      let primary = NSScreen.screens.first else { replyHandler(nil, "Invalid HUD bounds"); return }
                let height = max(160, h.rounded())
                panel.setFrame(NSRect(x: x.rounded(), y: primary.frame.maxY - y.rounded() - height,
                                      width: max(380, w.rounded()), height: height), display: true)
            default: replyHandler(nil, "Unknown HUD command"); return
            }
        }
        replyHandler(["visible": panel.isVisible], nil)
    }
}

/// The page's web view. A page gets no path for a file dropped on it; the app does: a drop of files from the system
/// keeps their paths for the page to ask for once its drop lands (files.droppedPaths: a terminal types them, quoted,
/// as Orca's desktop does), then goes on to the page as ever.
final class FireWebView: WKWebView {
    private var dropped: (paths: [String], at: Date)?

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self],
                                                         options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
        dropped = urls.isEmpty ? nil : (urls.map(\.path), Date())
        return super.performDragOperation(sender)
    }

    /// The paths of the drop just made, once, while it is fresh.
    func takeDroppedPaths(within seconds: TimeInterval = 5) -> [String] {
        defer { dropped = nil }
        guard let dropped, Date().timeIntervalSince(dropped.at) <= seconds else { return [] }
        return dropped.paths
    }
}
