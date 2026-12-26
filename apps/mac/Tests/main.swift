import Foundation

let area = CGRect(x: 0, y: 25, width: 1440, height: 875)
let initial = CGRect(x: 410, y: 97, width: 620, height: 320)
let saved = HUDPreferences.Frame(initial, primaryTop: 900)
precondition(HUDGeometry.frame(saved: nil, screens: [area], pointerArea: area) == initial)
precondition(HUDGeometry.frame(saved: [2000, 300, 620, 320], screens: [area], pointerArea: area) == initial)
precondition(HUDGeometry.frame(saved: saved.appKit(primaryTop: 900), screens: [area], pointerArea: area) == initial)
let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
defer { try? FileManager.default.removeItem(at: folder) }
let preferences = HUDPreferences(directory: folder)
try preferences.write("frame", saved)
precondition(preferences.read("frame", as: HUDPreferences.Frame.self)?.appKit(primaryTop: 900) == saved.appKit(primaryTop: 900))
try preferences.write("frame", HUDPreferences.Gesture(enabled: true))
precondition(preferences.read("frame", as: HUDPreferences.Gesture.self)?.enabled == true)
precondition([500, 501, 502, 600, 601].map { AccountPort.first(for: uid_t($0)) } ==
             [18848, 18848, 18849, 18947, 18848])
var attempted = [Int]()
let selected = try AccountPort.reserve(in: folder, uid: 502) { number in
    attempted.append(number)
    if number == 18849 { throw POSIXError(.EADDRINUSE) }
    return .nullDevice
}
precondition(attempted == [18849, 18850] && selected.number == 18850)
let reused = try AccountPort.reserve(in: folder, uid: 599) { _ in .nullDevice }
precondition(reused.number == selected.number)
do {
    _ = try AccountPort.reserve(in: folder, wait: 0) { number in
        precondition(number == selected.number)
        throw POSIXError(.EADDRINUSE)
    }
    preconditionFailure("Must keep a busy saved port")
} catch AccountPort.Failure.busy(let number) { precondition(number == selected.number) }
// The engine a forced quit left still holds it for a moment: waited for.
var tries = 0
let reopened = try AccountPort.reserve(in: folder) { _ in
    tries += 1
    if tries < 3 { throw POSIXError(.EADDRINUSE) }
    return .nullDevice
}
precondition(tries == 3 && reopened.number == selected.number)
let afterCollision = try String(contentsOf: folder.appendingPathComponent("port"), encoding: .utf8)
precondition(afterCollision == String(selected.number) + "\n")
// A damaged saved port (a full disk, a power cut) is chosen again, never a launch that can't go on.
let damagedFolder = folder.appendingPathComponent("damaged")
try FileManager.default.createDirectory(at: damagedFolder, withIntermediateDirectories: true)
for damaged in [Data(), Data("188".utf8), Data([0, 0, 0, 0, 0, 0]), Data([0xff]), Data("18850\n18851\n".utf8)] {
    try damaged.write(to: damagedFolder.appendingPathComponent("port"))
    let healed = try AccountPort.reserve(in: damagedFolder, uid: 599) { _ in .nullDevice }
    let kept = try String(contentsOf: damagedFolder.appendingPathComponent("port"), encoding: .utf8)
    precondition(kept == "\(healed.number)\n")
}
let exhaustedFolder = folder.appendingPathComponent("exhausted")
try FileManager.default.createDirectory(at: exhaustedFolder, withIntermediateDirectories: true)
var occupied = [Int]()
do {
    _ = try AccountPort.reserve(in: exhaustedFolder, uid: 600) { number in
        occupied.append(number)
        throw POSIXError(.EADDRINUSE)
    }
    preconditionFailure("Must stop at the upper bound")
} catch AccountPort.Failure.exhausted {
    precondition(occupied == Array(18947...18999))
    precondition(!FileManager.default.fileExists(atPath: exhaustedFolder.appendingPathComponent("port").path))
}
print("UID boundaries, first-launch step-up, saved port reuse and saved busy error passed, including range exhaustion.")
let env = ShellContract.environment(data: folder, logs: folder, secret: "session", payload: "commit", port: selected.number)
precondition(env["FIRE_PORT"] == String(selected.number) && env["FIRE_SESSION_SECRET"] == "session")
precondition(env["FIRE_DIR"] == folder.path && env["FIRE_LOG_DIR"] == folder.path)
precondition(env["FIRE_PAYLOAD_VERSION"] == "commit" && env["FIRE_SHELL_VERSION"] == ShellContract.version)
precondition(ShellMessage(1) == nil && ShellMessage(["type": 42]) == nil && ShellMessage(["type": ""]) == nil)
precondition(ShellMessage(["type": "hud.show", "chat": "abc"])?.fields["chat"] as? String == "abc")
var policy = RestartPolicy()
precondition(policy.delay(previousAvailable: true) == 1 && policy.delay(previousAvailable: true) == 2)
precondition(policy.delay(previousAvailable: true) == nil)
for _ in 0..<12 { precondition(policy.delay(previousAvailable: false)! <= 32) }
print("Geometry, preferences, launch contract, message parsing, back-off and three-failure fallback passed.")

try testPayloads(in: folder)
try await testStaleOfferRefresh(in: folder)
try testLaunchChoices(in: folder)
try await testNewest(in: folder)
testLaunchLines()
try testWindows(in: folder)
try testLaunchLook(in: folder)
