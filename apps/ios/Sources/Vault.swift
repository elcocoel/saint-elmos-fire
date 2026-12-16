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

    static var pairing: Pairing? {
        get { read("pairing").flatMap { try? JSONDecoder().decode(Pairing.self, from: $0) } }
        set {
            if let newValue { savePairing(newValue) } else { delete("pairing") }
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
