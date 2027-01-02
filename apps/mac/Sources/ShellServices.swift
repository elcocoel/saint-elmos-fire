import AppKit
import Carbon
import ServiceManagement
import Sparkle
import UserNotifications
import WebKit

extension MacShell {
    static let capabilities = ["notify", "notify.permission", "notify.sound", "badge", "shortcut.set", "shortcut.remove", "menuBar", "loginItem",
                               "openExternal", "keepAwake", "voice.state", "update.status", "update.install", "update.apply",
                               "window.state", "sleep", "wake", "deepLink", "versions", "files.droppedPaths", "files.opened", "paste"]
    /// Fire's own windows (FireWindows.swift): open one, focus or close one by key, list them; `windows` is the event
    /// every Fire window gets when one opens or closes.
    static let windowCapabilities = ["window.open", "window.focus", "window.close", "window.list", "windows"]
    /// Only the main window has these, so a second window never repeats a notification, the badge or a shortcut.
    static let mainWindowOnly: Set<String> = ["notify", "notify.permission", "notify.sound", "badge", "shortcut.set",
                                              "shortcut.remove", "deepLink", "files.opened"]
    func owns(_ url: URL) -> Bool {
        guard url.scheme == "http", url.host == "127.0.0.1", url.user == nil, url.password == nil else { return false }
        return doors.values.contains { $0.port == url.port }
    }
    func openExternal(_ url: URL) {
        guard ["http","https","mailto"].contains(url.scheme?.lowercased() ?? "") else { return }
        NSWorkspace.shared.open(url)
    }
    func emit(_ name: String, _ detail: Any, to page: WKWebView?) {
        guard let page, let url = page.url, owns(url) else { return }
        page.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('fire:'+name,{detail}))",
                                 arguments: ["name": name, "detail": detail], in: nil, in: .page, completionHandler: nil)
    }
    var pages: [WKWebView] {
        [mainPage, hudPage].compactMap { $0 } + windowList.windows.compactMap { extraPages[$0.key] }
            + doorWindows.values.compactMap { $0.contentView as? WKWebView }
    }
    func state(of page: WKWebView?) -> [String: Bool] {
        let w = page?.window
        return ["focused": w?.isKeyWindow == true && NSApp.isActive, "visible": w?.isVisible == true && w?.isMiniaturized == false,
                "occluded": w?.occlusionState.contains(.visible) != true]
    }
    func observeWindows() {
        let center = NotificationCenter.default
        for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification, NSWindow.didMiniaturizeNotification,
                     NSWindow.didDeminiaturizeNotification, NSWindow.didChangeOcclusionStateNotification,
                     NSApplication.didBecomeActiveNotification, NSApplication.didResignActiveNotification] {
            center.addObserver(self, selector: #selector(windowChanged), name: name, object: nil)
        }
        let workspace = NSWorkspace.shared.notificationCenter
        workspace.addObserver(self, selector: #selector(sleepWake(_:)), name: NSWorkspace.willSleepNotification, object: nil)
        workspace.addObserver(self, selector: #selector(sleepWake(_:)), name: NSWorkspace.didWakeNotification, object: nil)
        setMenuBar(UserDefaults.standard.bool(forKey: "ShowMenuBar"))
    }
    @objc func windowChanged() {
        for page in pages { emit("window.state", state(of: page), to: page) }
        markFocusedWindow()
    }
    @objc func sleepWake(_ note: Notification) {
        let name = note.name == NSWorkspace.didWakeNotification ? "wake" : "sleep"
        for page in pages { emit(name, [:], to: page) }
    }
    func application(_ application: NSApplication, open urls: [URL]) {
        pendingLinks += urls.filter { $0.scheme == "fire" }.map(\.absoluteString)
        // Files opened with Fire (Open with, a double click, a drop on its icon): the page asks for them, files.opened.
        let files = urls.filter(\.isFileURL).map(\.path)
        pendingFiles += files
        if engineReady, mainPage?.isLoading == false { deliverLinks() }
        if !files.isEmpty, main != nil { showMain() }
    }
    private func deliverLinks() {
        guard let url = mainPage?.url, owns(url) else { return }
        for link in pendingLinks { emit("deepLink", ["url": link], to: mainPage) }
        pendingLinks.removeAll()
        if painted, !pendingFiles.isEmpty { emit("files.opened", [:], to: mainPage) }
    }
    /// The opened files, once: after the splash, when the window holds the chats and panes it opens with.
    func takeOpenedFiles(for page: WKWebView?) -> [String] {
        guard painted, let page, page === mainPage else { return [] }
        defer { pendingFiles.removeAll() }
        return pendingFiles
    }
    func engineStatus(_ line: String, failed: Bool) {
        engineGeneration += 1
        engineReady = false
        painted = false
        setAwake(false)
        micPage = nil
        refreshMenuBar()
        overlay.show(line, failed: failed)
    }
    func engineStarted(_ origins: [String: String]) {
        let token = engine.secret
        let generation = engineGeneration
        doors = origins.compactMapValues { value in
            guard let url = URL(string: value), url.scheme == "http", url.host == "127.0.0.1",
                  url.user == nil, url.password == nil, let port = url.port, (1...65535).contains(port),
                  url.path.isEmpty, url.query == nil, url.fragment == nil else { return nil }
            return url
        }
        guard let origin = doors["fire"], let container = main.contentView else { return }
        if mainPage == nil {
            mainPage = page(hud: false, doorOrigin: origin)
            mainPage.frame = container.convert(main.contentLayoutRect, from: nil)  // below the bar the splash covers
            mainPage.autoresizingMask = [.width, .height]
            container.addSubview(mainPage, positioned: .below, relativeTo: nil)
        }
        rebuildWindowMenu()
        // Cookies are scoped to a host, not to a port. Deny all network loads into
        // other loopback listeners, including subresources and websocket requests.
        var filters = [["trigger": ["url-filter": ".*"], "action": ["type": "block-cookies"]],
                       ["trigger": ["url-filter": "^[a-z]+://127[.]0[.]0[.]1[:/]"], "action": ["type": "block"]]]
        for door in doors.values {
            guard let doorPort = door.port else { continue }
            for scheme in ["http", "ws"] {
                filters.append(["trigger": ["url-filter": "^" + scheme + "://127[.]0[.]0[.]1:" + String(doorPort) + "/"],
                                "action": ["type": "ignore-previous-rules"]])
            }
        }
        let rules = String(decoding: try! JSONEncoder().encode(filters), as: UTF8.self)
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "FireDoors", encodedContentRuleList: rules) {
            [weak self] rule, error in
            guard let self, let rule else { self?.engineStatus(error?.localizedDescription ?? "Could not isolate the engine page.", failed: true); return }
            guard self.engineGeneration == generation else { return }
            self.rule = rule
            guard let cookie = HTTPCookie(properties: [.name: "fire_session", .value: token, .path: "/",
                .originURL: origin, HTTPCookiePropertyKey("HttpOnly"): "TRUE",
                HTTPCookiePropertyKey("SameSite"): "Strict", .discard: "TRUE"]) else {
                self.engineStatus("Could not create the launch cookie.", failed: true); return
            }
            for page in self.pages {
                let controller = page.configuration.userContentController
                controller.removeAllContentRuleLists()
                controller.add(rule)
            }
            WKWebsiteDataStore.default().httpCookieStore.setCookie(cookie) {
                guard self.engineGeneration == generation else { return }
                self.engineReady = true
                self.mainPage.load(URLRequest(url: origin))
                for page in self.extraPages.values { page.load(URLRequest(url: origin)) }
                for (name, window) in self.doorWindows {
                    if let url = self.doors[name] { (window.contentView as? WKWebView)?.load(URLRequest(url: url)) }
                    else { window.close() }
                }
            }
        }
    }
    func didLoadFire() {
        guard engineReady else { return }
        guard let resource = Bundle.main.url(forResource: "door-probe", withExtension: "js", subdirectory: "fire-splash"),
              let probe = try? String(contentsOf: resource, encoding: .utf8) else {
            overlay.show("Fire’s launch resources are missing.", failed: true); return
        }
        waitForPaint(probe, generation: engineGeneration, deadline: Date().addingTimeInterval(12))
    }
    private func waitForPaint(_ probe: String, generation: Int, deadline: Date) {
        mainPage.evaluateJavaScript(probe) { [weak self] painted, _ in
            guard let self, self.engineReady, generation == self.engineGeneration else { return }
            if painted as? Bool != true {
                if Date() >= deadline { self.engine.failed("Fire could not display its page.") }
                else { DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                    if self.engineReady && generation == self.engineGeneration {
                        self.waitForPaint(probe, generation: generation, deadline: deadline)
                    }
                } }
                return
            }
            self.engine.painted()
            self.overlay.dismiss()
            self.painted = true
            self.deliverLinks()
            self.windowChanged()
            self.restoreWindows()
        }
    }
    /// The payload updater exists before the engine starts: every launch fetches the newest payload under the splash.
    /// Its checks begin once a payload is chosen.
    func makePayloadUpdates() {
        guard let repo = Bundle.main.object(forInfoDictionaryKey: "FireReleaseRepository") as? String, !repo.isEmpty,
              let releases = URL(string: "https://github.com/" + repo + "/releases/latest") else { return }
        let name = UserDefaults.standard.string(forKey: "PayloadChannel") == "beta" ? "fire-manifest-beta.json" : "fire-manifest.json"
        let updater = PayloadUpdates(store: engine.payloadStore, feeds: [releases.appendingPathComponent("download").appendingPathComponent(name)],
                                     shell: ShellContract.version, downloadPage: releases)
        payloadUpdates = updater
        updater.changed = { [weak self] in self?.payloadChanged() }
        engine.newest = { [weak updater] bundle, share in _ = await updater?.prepareNewest(bundle: bundle, share: share) }
        engine.onPrepared = { [weak self] in self?.startPayloadChecks() }
    }
    func startPayloadChecks() {
        guard !payloadChecksStarted, let updater = payloadUpdates else { return }
        payloadChecksStarted = true
        Task { await updater.check() }
        updateTimer = Timer.scheduledTimer(withTimeInterval: 86400, repeats: true) { _ in Task { await updater.check() } }
    }
    /// An offered payload downloads by itself, and once it is ready the rail's update link shows. One that needs a newer
    /// app waits for Sparkle, which is asked to look now.
    func payloadChanged() {
        guard let updater = payloadUpdates else { return }
        let state = updater.status
        if state["available"] as? Bool == true {
            if updater.needsShell {
                if !askedSparkleForShell, frameInstall == nil, sparkle?.updater.canCheckForUpdates == true {
                    askedSparkleForShell = true
                    sparkle?.updater.checkForUpdatesInBackground()
                }
            } else {
                Task { do { try await updater.stage() } catch { NSLog("Payload update: %@", error.localizedDescription) } }
            }
        }
        emitUpdateStatus()
    }
    var updateState: [String: Any] {
        var state = payloadUpdates?.status ?? ["available": false]
        if frameInstall != nil {
            state["frame"] = true
            state["page"] = nil  // an app update restarts the app
        }
        return state
    }
    func emitUpdateStatus(asked: Bool = false) {
        var state = updateState
        if asked { state["asked"] = true }
        for page in firePages { emit("update.status", state, to: page) }
    }
    /// The update link's click (one behaviour, one click). An app update installs and relaunches,
    /// and the new app switches a staged payload too. A payload that changes only the page becomes current and every
    /// page reloads from the engine: the screen blips. Any other payload restarts the engine under the splash. Never
    /// while voice is on or the HUD is open (the page turns listening off before it asks).
    func applyUpdate() -> String? {
        guard micPage == nil else { return "Voice is on." }
        guard hudPage == nil else { return "The HUD is open." }
        if let install = frameInstall {
            AppUpdateRecord.pressed(in: ShellContract.version)
            updateFailed = nil
            DispatchQueue.main.async { install() }
            return nil
        }
        guard engine.hasStaged else { return "No update is ready." }
        if payloadUpdates?.stagedPageOnly == true {
            guard engine.applyPage() else { return "Update waits for the next start" }
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                for page in self.pages { page.reloadFromOrigin() }
            }
            return nil
        }
        DispatchQueue.main.async { [weak self] in _ = self?.engine.apply() }
        return nil
    }
    /// One "Check for Updates…" for both updaters. What is already downloaded is offered at once; otherwise a payload
    /// is looked for and downloaded, and Sparkle answers for the app (including "You're up to date").
    @objc func checkForUpdates(_ sender: Any?) {
        if engine.hasStaged || frameInstall != nil { emitUpdateStatus(asked: true); return }
        Task { @MainActor in
            if let updater = payloadUpdates {
                await updater.check()
                if updater.status["available"] as? Bool == true, !updater.needsShell { try? await updater.stage() }
            }
            if engine.hasStaged {
                emitUpdateStatus(asked: true)
                if sparkle?.updater.canCheckForUpdates == true { sparkle?.updater.checkForUpdatesInBackground() }
            } else { sparkle?.checkForUpdates(sender) }
        }
    }
    nonisolated private static func notificationPermission(_ settings: UNNotificationSettings) -> String {
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral: return "allowed"
        case .notDetermined: return "notDetermined"
        default: return "denied"
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                             willPresent notification: UNNotification,
                                             withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    func handle(_ command: ShellMessage, page: WKWebView?, reply: @escaping (Any?, String?) -> Void) {
        let data = command.fields
        if let page, extraPages.values.contains(where: { $0 === page }), Self.mainWindowOnly.contains(command.type) {
            reply(nil, "Only the main window does that."); return
        }
        if command.type.hasPrefix("window."), command.type != "window.state" {
            guard let page, firePage(page) else { reply(nil, "Only Fire's windows do that."); return }
            windowCommand(command.type, data, reply: reply); return
        }
        switch command.type {
        case "versions": reply(["shell": ShellContract.version, "payload": engine.version], nil); return
        case "window.state": reply(state(of: page), nil); return
        case "files.droppedPaths": reply(["paths": (page as? FireWebView)?.takeDroppedPaths() ?? []], nil); return
        case "files.opened": reply(["paths": takeOpenedFiles(for: page)], nil); return
        case "update.status":
            var state = updateState
            if let page, page === mainPage {
                if data["seen"] as? Bool == true { updateFailed = nil }
                if updateFailed != nil, updateFailed?["errorDetails"] == nil {
                    updateFailed?["errorDetails"] = engine.details("").trimmingCharacters(in: .whitespacesAndNewlines)
                }
                if let updateFailed { state["failed"] = updateFailed }
            }
            reply(state, nil); return
        case "update.install":
            guard let updater = payloadUpdates else { reply(nil, "No update is available."); return }
            Task {
                do { try await updater.stage(); reply(self.updateState, nil) }
                catch { reply(nil, error.localizedDescription) }
            }
            return
        case "update.apply":
            if let problem = applyUpdate() { reply(nil, problem) } else { reply(true, nil) }
            return
        case "openExternal":
            guard let text = data["url"] as? String, let url = URL(string: text), ["https","http","mailto"].contains(url.scheme ?? "") else {
                reply(nil, "Expected a web or mail link."); return
            }
            openExternal(url)
        case "paste": // into the field that has the keyboard, as the Edit menu's
            guard let page, page.window?.isKeyWindow == true else { reply(nil, "The window isn't in front."); return }
            NSApp.sendAction(NSSelectorFromString("paste:"), to: page, from: nil)
        case "notify.permission":
            guard page != nil, page === mainPage else { reply(nil, "Use Fire Setup."); return }
            let center = UNUserNotificationCenter.current()
            let asked = "FireNotificationPermissionRequested"
            if data["request"] as? Bool == true, !UserDefaults.standard.bool(forKey: asked) {
                UserDefaults.standard.set(true, forKey: asked)
                center.getNotificationSettings { settings in
                    guard settings.authorizationStatus == .notDetermined else {
                        DispatchQueue.main.async { reply(["permission": Self.notificationPermission(settings)], nil) }
                        return
                    }
                    center.requestAuthorization(options: [.alert, .sound]) { allowed, error in
                        DispatchQueue.main.async { reply(["permission": allowed ? "allowed" : "denied"], error?.localizedDescription) }
                    }
                }
            } else {
                center.getNotificationSettings { settings in
                    DispatchQueue.main.async { reply(["permission": Self.notificationPermission(settings)], nil) }
                }
            }
            return
        case "notify":
            guard page != nil, page === mainPage,
                  let title = data["title"] as? String, !title.isEmpty, title.count <= 160,
                  let identifier = data["id"] as? String, identifier.count == 64 else {
                reply(nil, "Expected a Fire notification."); return
            }
            let body = String((data["body"] as? String ?? "").prefix(200))
            let sound = data["sound"] as? Bool == true
            let center = UNUserNotificationCenter.current()
            center.getNotificationSettings { settings in
                guard Self.notificationPermission(settings) == "allowed",
                      settings.alertSetting == .enabled || settings.notificationCenterSetting == .enabled else {
                    DispatchQueue.main.async { reply(["delivered": false], nil) }
                    return
                }
                let content = UNMutableNotificationContent()
                content.title = title
                content.body = body
                if sound && settings.soundSetting == .enabled { content.sound = .default }
                center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: nil)) { error in
                    DispatchQueue.main.async { reply(["delivered": error == nil], error?.localizedDescription) }
                }
            }
            return
        case "notify.sound":
            guard page != nil, page === mainPage, let volume = data["volume"] as? Double,
                  (0...100).contains(volume) else { reply(nil, "Expected a volume."); return }
            let sound = NSSound(named: NSSound.Name("Glass"))
            sound?.volume = Float(volume / 100)
            reply(["delivered": sound?.play() == true], nil)
            return
        case "badge":
            guard let count = data["count"] as? Int, count >= 0 else { reply(nil, "Expected a count."); return }
            NSApp.dockTile.badgeLabel = count == 0 ? nil : String(count)
        case "keepAwake":
            guard let active = data["active"] as? Bool else { reply(nil, "Expected active."); return }
            setAwake(active)
        case "voice.state":
            guard let active = data["active"] as? Bool, let muted = data["muted"] as? Bool else { reply(nil, "Expected voice state."); return }
            micPage = active ? page : nil
            self.muted = muted
            setAwake(active)
            refreshMenuBar()
        case "menuBar":
            guard let visible = data["visible"] as? Bool else { reply(nil, "Expected visible."); return }
            UserDefaults.standard.set(visible, forKey: "ShowMenuBar")
            setMenuBar(visible)
        case "loginItem":
            let service = SMAppService.mainApp
            if let enabled = data["enabled"] as? Bool {
                do { if enabled { try service.register() } else { try service.unregister() } }
                catch { reply(nil, error.localizedDescription); return }
            }
            reply(["enabled": service.status == .enabled, "requiresApproval": service.status == .requiresApproval], nil); return
        case "shortcut.set", "shortcut.remove":
            guard let id = data["id"] as? String, !id.isEmpty else { reply(nil, "Expected a shortcut id."); return }
            let old = keys.first { $0.value.id == id }
            if command.type == "shortcut.set" {
                guard let code = data["keyCode"] as? UInt32, code <= 127,
                      let flags = data["modifiers"] as? UInt32, flags > 0,
                      flags & ~UInt32(cmdKey | controlKey | optionKey | shiftKey) == 0 else { reply(nil, "Invalid Carbon shortcut."); return }
                if let old, old.value.code == code && old.value.flags == flags {
                    old.value.page = page
                    reply(true, nil); return
                }
                var ref: EventHotKeyRef?
                guard RegisterEventHotKey(code, flags, EventHotKeyID(signature: 0x454C4D4F, id: nextKey),
                                          GetApplicationEventTarget(), 0, &ref) == noErr, let ref else {
                    reply(nil, "Shortcut is already in use."); return
                }
                keys[nextKey] = RegisteredKey(id: id, ref: ref, code: code, flags: flags, page: page)
                nextKey += 1
            }
            if let old { UnregisterEventHotKey(old.value.ref); keys.removeValue(forKey: old.key) }
        default: reply(nil, "Unknown shell command."); return
        }
        reply(true, nil)
    }
    func setAwake(_ active: Bool) {
        for page in pages {
            page.configuration.preferences.inactiveSchedulingPolicy = active && (micPage == nil || page === micPage) ? .none : .throttle
        }
        if active && activity == nil {
            activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical],
                                                             reason: "Fire voice conversation")
        } else if !active, let activity { ProcessInfo.processInfo.endActivity(activity); self.activity = nil }
    }
    private func setMenuBar(_ visible: Bool) {
        if !visible, let item = statusItem { NSStatusBar.system.removeStatusItem(item); statusItem = nil }
        if visible && statusItem == nil { statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength) }
        refreshMenuBar()
    }
    func refreshMenuBar() {
        guard let item = statusItem else { return }
        let active = micPage != nil
        let label = !active ? "Microphone idle" : (muted ? "Microphone muted" : "Listening")
        item.button?.image = NSImage(systemSymbolName: active && !muted ? "mic.fill" : "mic.slash", accessibilityDescription: label)
        item.button?.toolTip = label
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.addItem(withTitle: label, action: nil, keyEquivalent: "").isEnabled = false
        let mute = add(menu, muted ? "Unmute" : "Mute", #selector(toggleMute))
        mute.isEnabled = active
        add(menu, "Open Fire", #selector(showMain))
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Fire", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        item.menu = menu
    }
    @objc private func toggleMute() { emit("mute", [:], to: micPage) }
    @discardableResult private func add(_ menu: NSMenu, _ title: String, _ action: Selector, _ key: String = "") -> NSMenuItem {
        let item = menu.addItem(withTitle: title, action: action, keyEquivalent: key)
        item.target = self
        return item
    }
    func installMenus() {
        guard let bar = NSApp.mainMenu else { return }
        let view = NSMenu(title: "View")
        add(view, "Reload", #selector(reloadDoor), "r")
        add(view, "Zoom In", #selector(zoom(_:)), "+").tag = 1
        add(view, "Zoom Out", #selector(zoom(_:)), "-").tag = -1
        add(view, "Actual Size", #selector(zoom(_:)), "0").tag = 0
        view.addItem(withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
            .keyEquivalentModifierMask = [.command, .control]
        let file = NSMenu(title: "File")
        add(file, "New Window", #selector(newWindow(_:)), "n").keyEquivalentModifierMask = [.command, .option]
        file.addItem(.separator())
        file.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let fileItem = NSMenuItem()
        fileItem.submenu = file
        bar.insertItem(fileItem, at: min(1, bar.numberOfItems))
        let windows = NSMenu(title: "Window")
        let help = NSMenu(title: "Help")
        add(help, "Acknowledgements", #selector(showAcknowledgements))
        add(help, "Show Fire Logs", #selector(showLogs))
        for menu in [view, windows, help] {
            let item = NSMenuItem()
            item.submenu = menu
            bar.addItem(item)
        }
        NSApp.windowsMenu = windows
        NSApp.helpMenu = help
        rebuildWindowMenu()
    }
    @objc private func showAcknowledgements() {
        if let url = Bundle.main.url(forResource: "THIRD-PARTY-NOTICES", withExtension: "md") { NSWorkspace.shared.open(url) }
    }
    @objc private func showLogs() { NSWorkspace.shared.open(ShellContract.logs) }
    private var currentPage: WKWebView? { pages.first { $0.window?.isKeyWindow == true } ?? mainPage }
    @objc private func reloadDoor() { currentPage?.reload() }
    @objc private func zoom(_ item: NSMenuItem) {
        guard let page = currentPage else { return }
        page.pageZoom = item.tag == 0 ? 1 : min(3, max(0.5, page.pageZoom + CGFloat(item.tag) * 0.1))
    }
    /// Minimize and Zoom, New Window, Fire's windows by number with the focused one ticked, then the other apps' doors.
    /// AppKit's own list leaves Fire's windows out (isExcludedFromWindowsMenu): this one names them.
    func rebuildWindowMenu() {
        guard let menu = NSApp.windowsMenu else { return }
        menu.removeAllItems()
        menu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        menu.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        menu.addItem(.separator())
        add(menu, "New Window", #selector(newWindow(_:)))
        menu.addItem(.separator())
        for entry in windowList.entries(focused: focusedWindowKey) {
            let item = add(menu, entry.title, #selector(focusWindowItem(_:)))
            item.representedObject = entry.key
            item.state = entry.focused ? .on : .off
            item.setAccessibilityIdentifier("window.entry.\(entry.number)")
        }
        let others = doors.keys.sorted().filter { $0 != "fire" }
        if !others.isEmpty { menu.addItem(.separator()) }
        for name in others {
            add(menu, name.capitalized, #selector(openDoor(_:))).representedObject = name
        }
    }
    /// Ticks the focused Fire window in the Window menu without rebuilding it.
    func markFocusedWindow() {
        let focused = focusedWindowKey
        for item in NSApp.windowsMenu?.items ?? [] where item.action == #selector(focusWindowItem(_:)) {
            item.state = item.representedObject as? String == focused ? .on : .off
        }
    }
    @objc private func focusWindowItem(_ item: NSMenuItem) {
        if let key = item.representedObject as? String { _ = focusWindow(key) }
    }
    @objc private func openDoor(_ item: NSMenuItem) {
        guard engineReady, let name = item.representedObject as? String, let url = doors[name] else { return }
        if let window = doorWindows[name] { window.makeKeyAndOrderFront(nil); return }
        let window = NSWindow(contentRect: main.frame, styleMask: Self.windowStyle, backing: .buffered, defer: false)
        window.title = name.capitalized
        window.isReleasedWhenClosed = false
        window.isExcludedFromWindowsMenu = true
        window.tabbingMode = .disallowed
        let web = page(hud: false, doorOrigin: url)
        window.contentView = web
        doorWindows[name] = window
        web.load(URLRequest(url: url))
        window.makeKeyAndOrderFront(nil)
    }
}

extension MacShell: SPUUpdaterDelegate {
    /// Sparkle downloaded an app update by itself (SUAutomaticallyUpdate). Keep its install-now handler for the page's
    /// Restart now; if it is never pressed, Sparkle installs at quit.
    func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem,
                 immediateInstallationBlock immediateInstallHandler: @escaping () -> Void) -> Bool {
        frameInstall = immediateInstallHandler
        emitUpdateStatus()
        return true
    }
}

/// Sparkle knows the app's own number (0.2.7), which the download page doesn't show. When there is nothing newer, its
/// sentence names the release instead: "Fire 0.2.109 is currently the newest version available." When there is a newer
/// app, both numbers stay the app's own: the feed has no release number for it.
extension MacShell: SPUStandardUserDriverDelegate, SUVersionDisplay {
    func standardUserDriverRequestsVersionDisplayer() -> (any SUVersionDisplay)? { self }
    func formatUpdateVersion(fromUpdate update: SUAppcastItem,
                             andBundleDisplayVersion inOutBundleDisplayVersion: AutoreleasingUnsafeMutablePointer<NSString>,
                             withBundleVersion bundleVersion: String) -> String { update.displayVersionString }
    func formatBundleDisplayVersion(_ bundleDisplayVersion: String, withBundleVersion bundleVersion: String,
                                    matchingUpdate: SUAppcastItem?) -> String { engine.payloadStore.release ?? bundleDisplayVersion }
}
