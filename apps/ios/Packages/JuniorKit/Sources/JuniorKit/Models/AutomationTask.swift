import Foundation

/// What an Automation runs: an instruction, or a skill with context.
public struct AutomationTask: Decodable, Sendable, Hashable {
  public var kind: String
  public var instruction: String?
  public var skill: String?
  public var context: String?

  /// The task as one line of text.
  public var text: String {
    switch kind {
    case "skill": [skill.map { "/\($0)" }, context].compactMap { $0 }.joined(separator: " ")
    default: instruction ?? ""
    }
  }
}
