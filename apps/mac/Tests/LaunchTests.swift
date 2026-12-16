import AppKit

/// The launch screen's look on the Mac: the shared script in JavaScriptCore, on a scratch data folder.
func testLaunchLook(in folder: URL) throws {
    let splash = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Resources/fire-splash")
    let state = folder.appendingPathComponent("launch/state")
    try FileManager.default.createDirectory(at: state, withIntermediateDirectories: true)
    func look(_ settings: String, dark: Bool) throws -> LaunchLook {
        try Data(settings.utf8).write(to: state.appendingPathComponent("fire_settings.json"))
        return LaunchLook(folder: splash, data: state.deletingLastPathComponent(), dark: dark)
    }
    let saved = #"{"values":{"constellation.appearance.themeId":"saint-elmo","constellation.appearance.mode":"light"}}"#
    let chosen = try look(saved, dark: true)
    precondition(chosen.colours?["background"] == "#f1eee6" && chosen.background != nil)
    precondition(chosen.appearance?.name == .aqua, "the buttons follow the theme, not the system")
    let print = chosen.launch["print"] as? [String: Any]
    for key in ["base", "mask"] {
        precondition(FileManager.default.fileExists(atPath: splash.appendingPathComponent(print?[key] as? String ?? "none").path))
    }
    precondition(JSONSerialization.isValidJSONObject(chosen.launch))
    let fallback = try look("{", dark: true)
    precondition(fallback.colours?["background"] == "#1f1a1f" && fallback.appearance?.name == .darkAqua)
    let gone = LaunchLook(folder: folder.appendingPathComponent("gone"), data: folder, dark: false)
    precondition(gone.colours == nil && gone.background == nil && JSONSerialization.isValidJSONObject(gone.launch))
    Swift.print("Launch look: the saved theme before the engine, the default when it can't be read, nothing when the files are gone.")
}
