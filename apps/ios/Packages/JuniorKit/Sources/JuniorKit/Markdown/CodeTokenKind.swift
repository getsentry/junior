import Foundation

/// Token roles for code blocks. The app maps them to the GitHub dark and light
/// themes that the dashboard's Shiki highlighter uses.
public enum CodeTokenKind: Equatable, Sendable {
  case plain, keyword, string, number, comment, function, type, property
}
