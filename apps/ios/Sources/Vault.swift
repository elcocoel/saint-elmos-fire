import Foundation
import Security

/// The Keychain: the paired Mac ({h, p, fp, token, device_id, n} and its learned routes) and this phone's own id, never backed up off the phone.
enum Vault {
    private static let service = "com.dearsaintelmo.fire.phone"

    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    private static func read(_ account: String) -> Data? {
        var lookup = query(account)
        lookup[kSecReturnData as String] = true
        lookup[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        return SecItemCopyMatching(lookup as CFDictionary, &out) == errSecSuccess ? out as? Data : nil
    }

    @discardableResult
    private static func write(_ account: String, _ data: Data) -> Bool {
        let item = query(account)
        let update: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        if SecItemUpdate(item as CFDictionary, update as CFDictionary) == errSecSuccess { return true }
        return SecItemAdd(item.merging(update) { $1 } as CFDictionary, nil) == errSecSuccess
    }

    private static func delete(_ account: String) { SecItemDelete(query(account) as CFDictionary) }

    /// The Keychain outlives a deleted app. On the first launch after an install, a pairing left from an earlier one is
    /// forgotten; an update keeps it. What tells them apart is the app's own folder, which goes with the app and stays
    /// through an update: a mark in it, or, for a build from before the mark, what WebKit and the settings left there.
    /// Only whether a file is there is asked, never what it says: iOS may start the app before the phone's first unlock,
    /// and then nothing can be read. The phone's own id stays, so a computer lists the phone paired again once.
    static func launched(home: URL = URL(fileURLWithPath: NSHomeDirectory())) {
        let files = FileManager.default, support = home.appending(path: "Library/Application Support")
        let mark = support.appending(path: "installed")
        guard !files.fileExists(atPath: mark.path) else { return }
        if !ranBefore(home) { (pairing, notify) = (nil, nil) }
        try? files.createDirectory(at: support, withIntermediateDirectories: true)
        files.createFile(atPath: mark.path, contents: nil)
    }

    private static func ranBefore(_ home: URL) -> Bool {
        let settings = "Library/Preferences/\(Bundle.main.bundleIdentifier ?? "").plist"
        return ["Library/WebKit", settings].contains {
            FileManager.default.fileExists(atPath: home.appending(path: $0).path)
        }
    }

    static var pairing: Pairing? {
        get { read("pairing").flatMap { try? JSONDecoder().decode(Pairing.self, from: $0) } }
        set {
            if let newValue { savePairing(newValue) } else { delete("pairing") }
        }
    }

    /// The pairings this phone let go of that their Macs haven't heard about (Goodbye.swift).
    static var letGo: [LetGo] {
        get { read("let-go").flatMap { try? JSONDecoder().decode([LetGo].self, from: $0) } ?? [] }
        set {
            if let data = try? JSONEncoder().encode(newValue), !newValue.isEmpty { write("let-go", data) } else { delete("let-go") }
        }
    }

    /// Notifications, while they are on (Notify.swift).
    static var notify: Notify.On? {
        get { read("notify").flatMap { try? JSONDecoder().decode(Notify.On.self, from: $0) } }
        set {
            if let newValue, let data = try? JSONEncoder().encode(newValue) { write("notify", data) } else { delete("notify") }
        }
    }

    /// Save the pairing; false when the Keychain refused it.
    @discardableResult
    static func savePairing(_ pairing: Pairing) -> Bool {
        guard let data = try? JSONEncoder().encode(pairing) else { return false }
        return write("pairing", data)
    }

    /// A random id this phone keeps for itself; the Mac lists and revokes the phone by it.
    static var deviceID: String {
        if let data = read("device-id"), let id = String(data: data, encoding: .utf8), !id.isEmpty { return id }
        let id = UUID().uuidString.lowercased()
        write("device-id", Data(id.utf8))
        return id
    }
}
