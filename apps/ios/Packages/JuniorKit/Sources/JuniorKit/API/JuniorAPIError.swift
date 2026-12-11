import Foundation

/// A failed call, in terms the UI can show.
public enum JuniorAPIError: Error, Equatable, Sendable, LocalizedError {
  /// No sign-in, or Junior ended it (expired, revoked, or the domain was removed).
  case signedOut
  case signIn(String)
  /// A tool refused the call, such as an unknown Conversation or a stale archive.
  case tool(String)
  case server(status: Int, message: String?)
  case decoding(String)
  case offline(String)

  public var errorDescription: String? {
    switch self {
    case .signedOut: "Sign in to Junior again."
    case .signIn(let detail): "Could not sign in. \(detail)"
    case .tool(let message): message
    case .server(_, let message?): message
    case .server(let status, nil): "Junior returned an error (\(status))."
    case .decoding(let detail): "Junior sent data this app cannot read. \(detail)"
    case .offline(let detail): "Could not reach Junior. \(detail)"
    }
  }
}
