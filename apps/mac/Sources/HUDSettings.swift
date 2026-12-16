import AppKit

final class HUDSettings: NSObject {
    let preferences: HUDPreferences
    let monitor: HUDModifierMonitor
    let menu = NSMenu(title: "HUD")
    private let toggleItem = NSMenuItem()
    private let gesture = NSMenuItem()
    private let status = NSMenuItem()
    private let retry = NSMenuItem()
    private let permission = NSMenuItem()
    var toggle: () -> Void = {}
    var materialChanged: () -> Void = {}
    private(set) var enabled: Bool
    // The HUD reads only the glass branch of the window translucency setting.
    struct Translucency: Codable {
        var mode: String?
        var material: String?
        var intensity: Int?
        var fade: Int?
        var scope: String?
    }
    private(set) var glass: Translucency
    private var observers: [(NotificationCenter, NSObjectProtocol)] = []

    init(preferences: HUDPreferences, monitor: HUDModifierMonitor) {
        self.preferences = preferences
        self.monitor = monitor
        enabled = preferences.read("hud-modifier.json", as: HUDPreferences.Gesture.self)?.enabled ?? false
        glass = preferences.read("translucency.json", as: Translucency.self) ?? Translucency()
        super.init()
        menu.autoenablesItems = false
        configure(toggleItem, title: "Toggle HUD", action: #selector(toggleHUD))
        let shortcut = preferences.read("hud-shortcut.json", as: Shortcut.self) ?? .standard
        applyShortcut(shortcut)
        menu.addItem(toggleItem)
        menu.addItem(item("Change HUD shortcut…", #selector(recordShortcut)))
        menu.addItem(item("Restore default HUD shortcut", #selector(resetShortcut)))
        menu.addItem(.separator())
        configure(gesture, title: "Summon HUD with a ⌘ Option tap", action: #selector(setGesture))
        configure(retry, title: "Retry HUD gesture", action: #selector(retryGesture))
        configure(permission, title: "Open Input Monitoring settings…", action: #selector(openPrivacy))
        for row in [gesture, status, permission, retry] { menu.addItem(row) }
        status.isEnabled = false
        menu.addItem(.separator())
        let materialMenu = NSMenu(title: "HUD glass")
        for (index, title) in ["Off", "Automatic", "Under window", "Popover", "Title bar", "Header"].enumerated() {
            let option = item(title, #selector(setGlass))
            option.tag = index
            materialMenu.addItem(option)
        }
        let material = NSMenuItem(title: "HUD glass", action: nil, keyEquivalent: "")
        material.submenu = materialMenu
        menu.addItem(material)
        monitor.changed = { [weak self] in self?.refresh() }
        refresh()
    }
    private func configure(_ row: NSMenuItem, title: String, action: Selector) {
        row.title = title; row.action = action; row.target = self
    }
    private func item(_ title: String, _ action: Selector, key: String = "") -> NSMenuItem {
        let row = NSMenuItem(title: title, action: action, keyEquivalent: key)
        row.target = self
        return row
    }
    @objc private func toggleHUD() { toggle() }
    struct Shortcut: Codable {
        let key: String
        let modifiers: UInt
        static let standard = Self(key: "h", modifiers: NSEvent.ModifierFlags([.command, .shift]).rawValue)
    }
    private func applyShortcut(_ shortcut: Shortcut) {
        toggleItem.keyEquivalent = shortcut.key
        toggleItem.keyEquivalentModifierMask = NSEvent.ModifierFlags(rawValue: shortcut.modifiers)
    }
    func handlesToggle(_ event: NSEvent) -> Bool {
        let flags = event.modifierFlags.intersection([.command, .option, .control, .shift])
        return !toggleItem.keyEquivalent.isEmpty && event.charactersIgnoringModifiers?.lowercased() == toggleItem.keyEquivalent
            && flags == toggleItem.keyEquivalentModifierMask
    }
    private func saveShortcut(_ shortcut: Shortcut) {
        do { try preferences.write("hud-shortcut.json", shortcut) } catch { NSApp.presentError(error); return }
        applyShortcut(shortcut)
    }
    @objc private func resetShortcut() { saveShortcut(.standard) }
    @objc private func recordShortcut() {
        let alert = NSAlert()
        alert.messageText = "Change HUD shortcut"
        alert.informativeText = "Press the shortcut to toggle the HUD in Fire. Delete clears it."
        alert.addButton(withTitle: "Cancel")
        var picked: Shortcut?
        let capture = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            guard event.window === alert.window else { return event }
            if event.keyCode == 53 { NSApp.stopModal(); return nil }
            if event.keyCode == 51 || event.keyCode == 117 {
                picked = Shortcut(key: "", modifiers: 0)
            } else if let key = event.charactersIgnoringModifiers?.lowercased(), key.count == 1 {
                let mask = event.modifierFlags.intersection([.command, .option, .control, .shift])
                picked = Shortcut(key: key, modifiers: mask.rawValue)
            } else { return event }
            NSApp.stopModal()
            return nil
        }
        alert.runModal()
        if let capture { NSEvent.removeMonitor(capture) }
        if let picked { saveShortcut(picked) }
    }
    @objc private func setGesture() {
        do { try preferences.write("hud-modifier.json", HUDPreferences.Gesture(enabled: !enabled)) }
        catch { NSApp.presentError(error); return }
        enabled.toggle()
        if enabled { monitor.start(requestPermission: true) } else { monitor.stop() }
        refresh()
    }
    @objc private func retryGesture() { if enabled { monitor.start(requestPermission: true) } }
    @objc private func openPrivacy() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent") {
            NSWorkspace.shared.open(url)
        }
    }
    @objc private func setGlass(_ sender: NSMenuItem) {
        let material: [String?] = [nil, nil, "under-window", "popover", "titlebar", "header"]
        var next = glass
        next.mode = sender.tag == 0 ? "clear" : "glass"
        next.material = material[sender.tag]
        if sender.tag != 0 && (next.intensity ?? 0) <= 0 { next.intensity = 29 }
        do { try preferences.write("translucency.json", next) } catch { NSApp.presentError(error); return }
        glass = next
        refresh()
        materialChanged()
    }
    func frost(engaged: Bool, dark: Bool) -> NSVisualEffectView.Material? {
        guard engaged, (glass.mode ?? ((glass.intensity ?? 0) > 0 ? "clear" : "glass")) == "glass",
              (glass.intensity ?? 29) > 0 else { return nil }
        switch glass.material ?? (dark ? "titlebar" : "header") {
        case "header": return .headerView
        case "titlebar": return .titlebar
        case "popover": return .popover
        default: return .underWindowBackground
        }
    }
    private func refresh() {
        gesture.state = enabled ? .on : .off
        let messages = ["starting": "Starting gesture monitor…", "input-permission": "Allow Fire in Input Monitoring, then retry.",
                        "missing-helper": "The gesture helper is missing.", "unavailable": "The gesture helper stopped."]
        status.title = messages[monitor.state] ?? ""
        status.isHidden = !enabled || messages[monitor.state] == nil
        permission.isHidden = !enabled || monitor.state != "input-permission"
        retry.isHidden = status.isHidden || monitor.state == "starting"
        let materialNames = ["off", "", "under-window", "popover", "titlebar", "header"]
        let selected = glass.mode == "clear" || glass.intensity == 0 ? "off" : glass.material ?? ""
        for option in menu.items.last?.submenu?.items ?? [] {
            option.state = materialNames[option.tag] == selected ? .on : .off
        }
    }
    func start() {
        func observe(_ center: NotificationCenter, _ name: Notification.Name, wake: Bool) {
            observers.append((center, center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                guard let self else { return }
                if wake { if self.enabled { self.monitor.start() } } else { self.monitor.stop() }
            }))
        }
        let ws = NSWorkspace.shared.notificationCenter
        observe(ws, NSWorkspace.willSleepNotification, wake: false)
        observe(ws, NSWorkspace.didWakeNotification, wake: true)
        let distributed = DistributedNotificationCenter.default()
        observe(distributed, .init("com.apple.screenIsLocked"), wake: false)
        observe(distributed, .init("com.apple.screenIsUnlocked"), wake: true)
        if enabled { monitor.start() }
    }
    func stop() {
        for (center, token) in observers { center.removeObserver(token) }
        observers.removeAll()
        monitor.stop()
    }
}
