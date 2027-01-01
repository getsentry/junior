#if DEBUG
  import Foundation
  import JuniorKit

  extension AppModel {
    /// A demo app at a fixed time, for previews. Its calls never finish, so a
    /// screen keeps the data that its preview sets.
    public static func preview(spaces: [Space] = Space.previews) -> AppModel {
      let now = Date.junior("2026-08-07T12:00:00Z")
      let app = AppModel(launch: LaunchOptions(server: JuniorServer.demo.baseURL, fixedNow: now))
      app.client = JuniorClient(
        server: .demo, store: PreviewCredentialStore(),
        transport: { _ in
          try await Task.sleep(for: .seconds(86_400))
          throw CancellationError()
        })
      app.spaces = spaces
      app.serverVersion = "0.314.0"
      app.serverVersionCheckedAt = now
      app.changelogBadge = false
      return app
    }
  }

  extension Space {
    public static var previews: [Space] {
      decodedPreview(
        """
        [
          { "id": "billing", "name": "Billing migration", "visibility": "public", "rootThreadId": "billing-root" },
          { "id": "mobile", "name": "Mobile app", "visibility": "public", "rootThreadId": "mobile-root" },
          { "id": "pricing", "name": "Pricing launch", "visibility": "private", "rootThreadId": "pricing-root" }
        ]
        """)
    }
  }

  public func decodedPreview<Value: Decodable>(_ json: String) -> Value {
    do {
      return try JSONDecoder.junior.decode(Value.self, from: Data(json.utf8))
    } catch {
      fatalError("Preview data does not decode: \(error)")
    }
  }

  /// Signed in, without the Keychain.
  private struct PreviewCredentialStore: CredentialStore {
    func load() -> OAuthCredentials? {
      OAuthCredentials(
        server: .demo, clientID: "preview", tokenEndpoint: JuniorServer.demo.apiURL, accessToken: "preview",
        refreshToken: nil, expiresAt: .distantFuture, scope: nil)
    }

    func save(_ credentials: OAuthCredentials?) {}
  }
#endif
