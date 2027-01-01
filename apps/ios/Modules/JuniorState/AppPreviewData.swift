#if DEBUG
  import Foundation
  import JuniorKit

  extension AppModel {
    /// A demo app at a fixed time, for previews. Its calls never finish, so a
    /// screen keeps the data that its preview sets.
    public static var preview: AppModel {
      let now = Date.junior("2026-08-07T12:00:00Z")
      let app = AppModel(launch: LaunchOptions(server: JuniorServer.demo.baseURL, fixedNow: now))
      app.client = JuniorClient(
        server: .demo, store: PreviewCredentialStore(),
        transport: { _ in
          try await Task.sleep(for: .seconds(86_400))
          throw CancellationError()
        })
      app.serverVersion = "0.314.0"
      app.serverVersionCheckedAt = now
      app.changelogBadge = false
      return app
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
