import Foundation
import Security

/// The sign-in, kept in the Keychain for this device only. The item is in
/// the app's default access group, its application identifier, which the
/// share extension also lists (`JuniorShare.entitlements`), so both read and
/// save the same sign-in.
public struct KeychainCredentialStore: CredentialStore {
  public init() {}

  private var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "io.sentry.junior",
      kSecAttrAccount as String: "mcp-credentials",
    ]
  }

  public func load() -> OAuthCredentials? {
    var request = query
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    guard SecItemCopyMatching(request as CFDictionary, &item) == errSecSuccess, let data = item as? Data else {
      return nil
    }
    return try? JSONDecoder().decode(OAuthCredentials.self, from: data)
  }

  public func save(_ credentials: OAuthCredentials?) {
    SecItemDelete(query as CFDictionary)
    guard let credentials, let data = try? JSONEncoder().encode(credentials) else { return }
    var item = query
    item[kSecValueData as String] = data
    item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    SecItemAdd(item as CFDictionary, nil)
  }
}
