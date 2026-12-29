import Foundation
import Security

struct Keychain: SecretStore {
    private func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "com.zixiaocpu.toe.translation",
         kSecAttrAccount as String: account]
    }

    func read(_ account: String) throws -> String? {
        var item: CFTypeRef?
        var attributes = query(account)
        attributes[kSecReturnData as String] = true
        let status = SecItemCopyMatching(attributes as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else {
            throw ToEError("无法读取钥匙串，请允许「\(AppBrand.name)」访问已保存的密钥。")
        }
        return String(data: data, encoding: .utf8)
    }

    func write(_ key: String?, account: String) throws {
        let attributes = query(account)
        var status: OSStatus
        if let key {
            let change = [kSecValueData as String: Data(key.utf8)]
            status = SecItemUpdate(attributes as CFDictionary, change as CFDictionary)
            if status == errSecItemNotFound {
                let new = attributes.merging(change) { _, v in v }
                status = SecItemAdd(new as CFDictionary, nil)
            }
        } else {
            status = SecItemDelete(attributes as CFDictionary)
            if status == errSecItemNotFound { return }
        }
        guard status == errSecSuccess else { throw ToEError("无法更新钥匙串，请检查系统权限后重试。") }
    }
}
