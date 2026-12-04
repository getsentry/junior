import Foundation

public struct CodeToken: Equatable, Sendable {
  public var text: String
  public var kind: CodeTokenKind
}
