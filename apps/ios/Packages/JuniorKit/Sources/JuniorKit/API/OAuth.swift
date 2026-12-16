import CryptoKit
import Foundation

/// The scopes of Junior's MCP server that the app uses. It asks for all of them.
public let mcpScopes = [
  "conversations:read", "conversations:manage", "conversations:write", "inbox_items:read", "automations:read",
]

/// The scope of the REST API, which covers all of it.
public let apiScope = "api"

/// The PKCE S256 challenge for a verifier.
func codeChallenge(_ verifier: CodeVerifier) -> String {
  base64URL(Data(SHA256.hash(data: Data(verifier.rawValue.utf8))))
}

func randomToken(bytes count: Int) -> String {
  var generator = SystemRandomNumberGenerator()
  return base64URL(Data((0..<count).map { _ in UInt8.random(in: .min ... .max, using: &generator) }))
}

private func base64URL(_ data: Data) -> String {
  data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
    .replacingOccurrences(of: "=", with: "")
}

func formEncode(_ value: String) -> String {
  value.addingPercentEncoding(
    withAllowedCharacters: CharacterSet(
      charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")) ?? value
}
