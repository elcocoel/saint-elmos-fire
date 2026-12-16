import AppKit
import WebKit

/// Fire's windows on the Mac (FireWindows.swift holds the list): New Window (File and Window menus, the Dock menu,
/// Option-Command-N; Orca 1.4.310 has no shortcut for it and uses Command-N and Shift-Command-N for a new workspace,
/// which Fire's page mirrors), the Window menu's list, the page's `window.*` messages, and reopening at launch.
///
/// Every window is the same engine page in its own WKWebView, with the bridge, the HUD button, update status and
/// reloads, sleep and wake, window state, the mic lease and microphone permission. Kept to the main window: the
/// launch splash and its paint check, deep links, notifications, the badge and global shortcuts. An engine restart
/// shows the splash over the main window and reloads the others once the engine is back.
extension MacShell {
    /// Fire's own windows' pages: the main one, then the others.
    var firePages: [WKWebView] {
        [mainPage].compactMap { $0 } + windowList.windows.compactMap { extraPages[$0.key] }
    }
    func firePage(_ page: WKWebView) -> Bool { firePages.contains { $0 === page } }
    func extraKey(of window: NSWindow) -> String? { extraWindows.first { $0.value === window }?.key }
    var focusedWindowKey: String? {
        if main?.isKeyWindow == true { return FireWindows.mainKey }
        return extraWindows.first { $0.value.isKeyWindow }?.key
    }
    /// The Fire window in front: the key one, else the main one.
    var keyFirePage: WKWebView? {
        guard let key = focusedWindowKey else { return mainPage }
        return key == FireWindows.mainKey ? mainPage : extraPages[key]
    }

    @objc func newWindow(_ sender: Any?) {
        if openWindow() == nil { NSSound.beep() }
    }

    /// Opens a Fire window: a saved one at launch, or a new one cascaded from the window in front. Nothing before the
    /// first launch's windows are back (the saved list stays whole until then) or past the limit.
    @discardableResult func openWindow(_ saved: FireWindows.Window? = nil, focus: Bool = true) -> FireWindows.Window? {
        guard let origin = doors["fire"], restoredWindows || saved != nil else { return nil }
        let source = keyFirePage?.window ?? main!
        let record: FireWindows.Window
        if let saved { record = saved } else {
            guard let opened = windowList.open(frame: FireWindows.cascade(from: source.frame, area: source.screen?.visibleFrame))
            else { return nil }
            record = opened
        }
        let frame = FireWindows.restoredFrame(record.frame, screens: NSScreen.screens.map(\.visibleFrame))
            ?? FireWindows.cascade(from: main.frame, area: main.screen?.visibleFrame ?? NSScreen.main?.visibleFrame)
        let window = NSWindow(contentRect: frame, styleMask: Self.windowStyle, backing: .buffered, defer: false)
        window.setFrame(frame, display: false)
        window.isReleasedWhenClosed = false
        window.title = FireWindows.title(number: record.number)
        window.isExcludedFromWindowsMenu = true
        window.tabbingMode = .disallowed
        window.minSize = FireWindows.minimum
        window.identifier = NSUserInterfaceItemIdentifier("fire.window." + record.key)
        window.setAccessibilityIdentifier("fire.window.\(record.number)")
        window.delegate = self
        addHUDButton(to: window)
        let web = page(hud: false, doorOrigin: origin, key: record.key, number: record.number)
        window.contentView = web
        extraWindows[record.key] = window
        extraPages[record.key] = web
        if engineReady { web.load(URLRequest(url: origin)) }
        if focus { window.makeKeyAndOrderFront(nil) } else { window.orderFront(nil) }
        if record.fullScreen == true { window.toggleFullScreen(nil) }
        windowsChanged()
        return record
    }

    /// Brings a Fire window to the front by key. A window the HUD stands in for comes back by closing the HUD.
    func focusWindow(_ key: String) -> Bool {
        let target = key == FireWindows.mainKey ? mainPage : extraPages[key]
        guard let target, let window = target.window ?? (key == FireWindows.mainKey ? main : nil) else { return false }
        if hudPage != nil, hudOpener === target { hide(); return true }
        window.deminiaturize(nil)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        return true
    }

    /// A window the user closed (or a page closed with `window.close`) leaves the list for good; at quit the list
    /// stays as it is, for the next launch.
    func windowClosed(_ key: String) {
        guard let web = extraPages.removeValue(forKey: key) else { return }
        let window = extraWindows.removeValue(forKey: key)
        fullScreenKeys.remove(key)
        web.stopLoading()
        web.configuration.userContentController.removeScriptMessageHandler(forName: "fire", contentWorld: .page)
        window?.contentView = nil
        window?.delegate = nil
        if micPage === web { micPage = nil; setAwake(false); refreshMenuBar() }
        for registered in keys.values where registered.page === web { registered.page = mainPage }
        if !terminating { windowList.close(key) }
        windowsChanged()
    }

    /// The list changed: save it, rebuild the Window menu, tell every Fire window.
    func windowsChanged() {
        saveWindowList()
        rebuildWindowMenu()
        for page in firePages { emitWindows(to: page) }
    }

    var windowEntries: [[String: Any]] {
        windowList.entries(focused: focusedWindowKey).map { ["key": $0.key, "number": $0.number, "title": $0.title] }
    }
    func emitWindows(to page: WKWebView) { emit("windows", ["windows": windowEntries], to: page) }

    func windowCommand(_ type: String, _ data: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        switch type {
        case "window.open":
            guard engineReady, let record = openWindow(focus: data["focus"] as? Bool ?? true) else {
                reply(nil, windowList.canOpen ? "Fire isn't ready for another window yet." : "That's as many windows as Fire opens."); return
            }
            reply(["key": record.key, "number": record.number], nil)
        case "window.focus":
            guard let key = data["key"] as? String, focusWindow(key) else { reply(nil, "No such window."); return }
            reply(true, nil)
        case "window.close":
            guard let key = data["key"] as? String, let window = extraWindows[key] else {
                reply(nil, "Only a window New Window opened closes this way."); return
            }
            window.close()
            reply(true, nil)
        case "window.list":
            reply(["windows": windowEntries], nil)
        default:
            reply(nil, "Unknown shell command.")
        }
    }

    /// The saved list, once the first launch's windows are back (until then the file on disk is the one to keep).
    func saveWindowList() {
        windowListTimer?.invalidate()
        guard restoredWindows else { return }
        for (key, window) in extraWindows {
            windowList.place(key, frame: window.frame, fullScreen: fullScreenKeys.contains(key))
        }
        do { try HUDPreferences().write(FireWindows.file, windowList.saved) }
        catch { NSLog("Saving Fire's windows failed: %@", error.localizedDescription) }
    }
    func scheduleWindowListSave() {
        guard restoredWindows else { return }
        windowListTimer?.invalidate()
        windowListTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: false) { [weak self] _ in self?.saveWindowList() }
    }

    /// After the main window's first paint: the windows open at the last quit come back, behind the main one.
    func restoreWindows() {
        guard !restoredWindows else { return }
        windowList = FireWindows(restoring: HUDPreferences().read(FireWindows.file, as: FireWindows.Saved.self))
        for record in windowList.windows { openWindow(record, focus: false) }
        restoredWindows = true
        windowsChanged()
        if !windowList.windows.isEmpty, main.isVisible, hudPage == nil { main.makeKeyAndOrderFront(nil) }
    }

    func windowWillEnterFullScreen(_ notification: Notification) {
        if let window = notification.object as? NSWindow, let key = extraKey(of: window) { fullScreenKeys.insert(key) }
    }
    func windowDidExitFullScreen(_ notification: Notification) {
        guard let window = notification.object as? NSWindow, let key = extraKey(of: window) else { return }
        fullScreenKeys.remove(key)
        scheduleWindowListSave()
    }
    func windowDidEnterFullScreen(_ notification: Notification) { scheduleWindowListSave() }
}
