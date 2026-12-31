import Foundation
import JRYDeskCore
import Security

final class DefaultsStore: KeyValueStore {
    private let defaults: UserDefaults

    init(_ defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    func data(forKey key: String) -> Data? {
        defaults.data(forKey: key)
    }

    func set(_ data: Data?, forKey key: String) {
        if let data {
            defaults.set(data, forKey: key)
        } else {
            defaults.removeObject(forKey: key)
        }
    }
}

/// Some sideloading tools sign apps in a way that makes the keychain refuse every call. Values then live in memory:
/// the running session goes on, and only the stored login is lost when the app quits.
final class KeychainStore: KeyValueStore {
    private let service: String
    private var memory: [String: Data] = [:]
    /// Deleted here although the keychain would not do it, so it must not come back.
    private var removed: Set<String> = []

    init(service: String = "app.jrydesk.ios") {
        self.service = service
    }

    func data(forKey key: String) -> Data? {
        if let value = memory[key] { return value }
        if removed.contains(key) { return nil }
        var query = item(key)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess else { return nil }
        return result as? Data
    }

    func set(_ data: Data?, forKey key: String) {
        guard let data else {
            memory[key] = nil
            let status = SecItemDelete(item(key) as CFDictionary)
            if status == errSecSuccess || status == errSecItemNotFound {
                removed.remove(key)
            } else {
                removed.insert(key)
            }
            return
        }
        removed.remove(key)
        let values: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        var status = SecItemUpdate(item(key) as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            let added = item(key).merging(values) { _, new in new }
            status = SecItemAdd(added as CFDictionary, nil)
        }
        memory[key] = status == errSecSuccess ? nil : data
    }

    private func item(_ key: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
        ]
    }
}
