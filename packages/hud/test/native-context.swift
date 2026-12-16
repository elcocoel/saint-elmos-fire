import Foundation

let display = CGRect(x: 0, y: 0, width: 1440, height: 900)
let otherDisplay = display.offsetBy(dx: -1440, dy: 0)
let windowed = CGRect(x: 100, y: 100, width: 500, height: 400)
func row(_ name: String, _ bounds: CGRect, _ pid: Int32 = 2) -> DesktopWindow {
    DesktopWindow(owner: name, title: "", pid: pid, id: Int(pid), bounds: bounds)
}
let own = row("Fire", windowed, 1)
let game = row("Game", display)
let app = row("Editor", windowed)
func detects(_ windows: [DesktopWindow], _ previous: Bool = false) -> String? {
    var state = FullscreenWatch()
    if previous { state.update([game], display: display, pid: 1) }
    state.update(windows, display: display, pid: 1)
    return state.activeApp
}
precondition(detects([own, game]) == "Game")
precondition(detects([row("Rounded", display.insetBy(dx: 2, dy: 2))]) == "Rounded")
precondition(detects([row("Oversize", display.insetBy(dx: -1, dy: -1))]) == "Oversize")
precondition(detects([row("Maximized", display.insetBy(dx: 0, dy: 20))]) == nil)
precondition(detects([row("Other", otherDisplay)]) == nil)
precondition(detects([row("Fire", display, 1)]) == nil)
for shell in ["Dock", "Finder", "WindowManager", " window server "] {
    precondition(detects([row(shell, display)]) == nil)
}
precondition(detects([app, game]) == nil)
precondition(detects([app, game], true) == "Game")
precondition(detects([app], true) == nil)
precondition(detects([row("Minimized", .zero), row("Elsewhere", otherDisplay), game]) == "Game")
var watch = FullscreenWatch()
watch.update([game], display: display, pid: 1)
watch.update(nil, display: display, pid: 1)
precondition(!watch.finished && watch.activeApp == "Game")
watch.update([game], display: display, pid: 1)
precondition(watch.failures == 0)
watch.update(nil, display: display, pid: 1)
watch.update(nil, display: display, pid: 1)
precondition(watch.finished && watch.activeApp == nil)
watch.update([game], display: display, pid: 1)
precondition(watch.activeApp == nil)
func below(_ windows: [DesktopWindow]) -> (String?, String?) {
    let result = DesktopWindow.frontToBack(below: windowed, in: windows, pid: 1)
    return (result.below?.owner, result.frontmost?.owner)
}
precondition(below([app, own, row("Far", otherDisplay), own, game]) == ("Game", "Editor"))
precondition(below([app, own]) == (nil, "Editor"))
precondition(below([app]) == ("Editor", "Editor"))
precondition(below([]) == (nil, nil))
precondition(below([own, row("Adjacent", windowed.offsetBy(dx: windowed.width, dy: 0))]) == (nil, "Adjacent"))
print("Fullscreen entry, hysteresis, watch failure and overlapping window cases passed.")

var pendingEnumeration: (([DesktopWindow]?) -> Void)?
var reads = 0
var publications: [String?] = []
let feed = FullscreenFeed(pid: 1, display: { display }, enumerate: { done in
    reads += 1; pendingEnumeration = done
}, publish: { publications.append($0) })
feed.tick()
feed.tick()
precondition(reads == 1)
pendingEnumeration?([game])
feed.tick()
pendingEnumeration?([app, game])
precondition(publications == ["Game"])
feed.tick()
pendingEnumeration?([app])
precondition(publications == ["Game", nil])
feed.tick()
feed.stop()
pendingEnumeration?([game])
precondition(publications == ["Game", nil])
print("Fullscreen poll overlap, publish-on-change and close-in-flight passed.")

let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
defer { try? FileManager.default.removeItem(at: directory) }
let prefs = HUDPreferences(directory: directory)
precondition(prefs.read("hud-modifier.json", as: HUDPreferences.Gesture.self) == nil)
try prefs.write("hud-modifier.json", HUDPreferences.Gesture(enabled: true))
precondition(prefs.read("hud-modifier.json", as: HUDPreferences.Gesture.self)?.enabled == true)
try prefs.write("hud-state.json", HUDPreferences.Frame(windowed, primaryTop: display.maxY))
precondition(prefs.read("hud-state.json", as: HUDPreferences.Frame.self)?.appKit(primaryTop: 900) == [100, 100, 500, 400])
try Data("{}".utf8).write(to: directory.appendingPathComponent("hud-state.json"))
precondition(prefs.read("hud-state.json", as: HUDPreferences.Frame.self) == nil)
print("Atomic gesture and top-left frame round trips, absent and invalid JSON passed.")

let helper = directory.appendingPathComponent("fake-monitor")
func install(_ script: String) throws {
    try ("#!/bin/sh\n" + script).write(to: helper, atomically: true, encoding: .utf8)
    try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: helper.path)
}
func until(_ predicate: () -> Bool) {
    let deadline = Date(timeIntervalSinceNow: 2)
    while !predicate() && Date() < deadline { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.01)) }
    precondition(predicate())
}
let monitor = HUDModifierMonitor(executable: helper)
let settings = HUDSettings(preferences: HUDPreferences(directory: directory.appendingPathComponent("clean")), monitor: monitor)
precondition(!settings.enabled)
precondition(settings.frost(engaged: false, dark: true) == nil)
precondition(settings.frost(engaged: true, dark: true) == .titlebar)
precondition(settings.frost(engaged: true, dark: false) == .headerView)
var summons = 0
monitor.summon = { summons += 1 }
monitor.start()
precondition(monitor.state == "missing-helper")
try install("""
[ "$#" -eq 0 ] || exit 1
printf '%s\\n' '{"type":"summon"}' '{"type":"ready"}' '{"type":"summon"}'
read -r line
""")
monitor.start()
until { summons == 1 && monitor.state == "ready" }
monitor.stop()
precondition(monitor.state == "disabled")
try install("""
[ "$1" = "--request-permission" ] || exit 1
printf '%s\\n' '{"type":"error","code":"permission-required"}'
""")
monitor.start(requestPermission: true)
until { monitor.state == "input-permission" }
precondition(summons == 1)
print("Modifier monitor opt-in, readiness, clean summon, shutdown and permission denial passed.")
