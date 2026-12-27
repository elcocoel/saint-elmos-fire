import Foundation

struct ShellContract {
    static let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("Fire")
    static let logs = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/Fire")
    static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.1.1"
    static func environment(data: URL, logs: URL, secret: String, payload: String, port: Int) -> [String: String] {
        ["FIRE_UV": Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/uv").path,
         "FIRE_DIR": data.path, "FIRE_LOG_DIR": logs.path, "FIRE_PORT": String(port),
         "FIRE_SESSION_SECRET": secret, "FIRE_SHELL_VERSION": version, "FIRE_PAYLOAD_VERSION": payload,
         "FIRE_PARENT_PID": String(ProcessInfo.processInfo.processIdentifier), "FIRE_INHERITED_SOCKET": "1"]
    }
}

struct RestartPolicy {
    var failures = 0
    mutating func delay(previousAvailable: Bool) -> TimeInterval? {
        failures += 1
        if failures >= 3 && previousAvailable { return nil }
        return TimeInterval(1 << min(failures - 1, 5))
    }
}

struct ShellMessage {
    let type: String
    let fields: [String: Any]
    init?(_ body: Any) {
        guard let fields = body as? [String: Any], let type = fields["type"] as? String, !type.isEmpty else { return nil }
        self.fields = fields
        self.type = type
    }
}

/// The user pressed an app update: remembered until an app opens again. The same one opening means Sparkle didn't get it
/// in place. The words are Windows' and Linux's (apps/desktop/app-update.cjs `LINE.stopped`).
enum AppUpdateRecord {
    static let line = "The update didn’t go through. Fire is as it was."
    private static let key = "AppUpdateFrom"
    static func pressed(in version: String, _ store: UserDefaults = .standard) { store.set(version, forKey: key) }
    static func failed(as version: String, _ store: UserDefaults = .standard) -> Bool {
        defer { store.removeObject(forKey: key) }
        return store.string(forKey: key) == version
    }
}
