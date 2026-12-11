import JuniorKit
import Security
import SwiftUI

/// One sign-in, kept in the Keychain for this device only.
struct KeychainStore<Value: Codable & Sendable>: Sendable {
  let account: String

  private var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "io.sentry.junior",
      kSecAttrAccount as String: account,
    ]
  }

  func load() -> Value? {
    var request = query
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    guard SecItemCopyMatching(request as CFDictionary, &item) == errSecSuccess, let data = item as? Data else {
      return nil
    }
    return try? JSONDecoder().decode(Value.self, from: data)
  }

  func save(_ credentials: Value?) {
    SecItemDelete(query as CFDictionary)
    guard let credentials, let data = try? JSONEncoder().encode(credentials) else { return }
    var item = query
    item[kSecValueData as String] = data
    item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    SecItemAdd(item as CFDictionary, nil)
  }
}

extension KeychainStore: CredentialStore where Value == OAuthCredentials {}
extension KeychainStore: SessionStore where Value == SessionCredentials {}
