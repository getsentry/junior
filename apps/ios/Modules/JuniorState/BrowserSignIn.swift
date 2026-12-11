import AuthenticationServices
import JuniorKit
import UIKit

/// Sign in to Junior in the system browser sheet, then get the MCP tokens
/// with the session. Junior knows this app, and redirects to the app's
/// `junior-ios` URL scheme; the sheet gives that redirect back only to this
/// app.
@MainActor
final class BrowserSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
  private static let callbackScheme = "junior-ios"
  private var session: ASWebAuthenticationSession?

  func run(_ oauth: OAuthClient, session: SessionSignInClient) async throws -> (OAuthCredentials, SessionCredentials) {
    let signIn = session.begin(clientID: oauth.clientID, redirectURI: "\(Self.callbackScheme)://oauth/callback")
    let callback = try await open(signIn.authorizeURL)
    let appSession = try await session.finish(signIn, callback: callback)
    do {
      return (try await oauth.tokens(for: appSession), appSession)
    } catch {
      // Do not leave a session that the app will not keep.
      await session.signOut(appSession)
      throw error
    }
  }

  /// Open `url` in the sheet and return the `junior-ios` URL it ends on.
  private func open(_ url: URL) async throws -> URL {
    #if DEBUG
      // UI tests sign in to the mock server, which approves at once. The
      // sheet's view service is slow to start on CI, and a relaunch while it
      // goes away can hang, so they read the redirect without the sheet.
      if LaunchArgument.signInWithoutSheet.isOn { return try await Self.redirect(from: url) }
    #endif
    defer { session = nil }
    return try await withCheckedThrowingContinuation { continuation in
      let once = ResumeOnce(continuation)
      let session = ASWebAuthenticationSession(url: url, callbackURLScheme: Self.callbackScheme) {
        url, error in
        if let url {
          once.resume(returning: url)
        } else {
          once.resume(throwing: error ?? CancellationError())
        }
      }
      session.prefersEphemeralWebBrowserSession = true
      session.presentationContextProvider = self
      self.session = session
      if !session.start() { once.resume(throwing: JuniorAPIError.signIn("The browser did not open.")) }
    }
  }

  #if DEBUG
    /// The `junior-ios` URL that the authorize page redirects to, read
    /// without following it.
    private static func redirect(from authorizeURL: URL) async throws -> URL {
      let (_, response) = try await URLSession.shared.data(from: authorizeURL, delegate: StopAtRedirect())
      guard let location = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Location"),
        let callback = URL(string: location), callback.scheme == callbackScheme
      else { throw JuniorAPIError.signIn("The sign-in did not return to the app.") }
      return callback
    }
  #endif

  nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    MainActor.assumeIsolated {
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        .first(where: \.isKeyWindow) ?? ASPresentationAnchor()
    }
  }
}
