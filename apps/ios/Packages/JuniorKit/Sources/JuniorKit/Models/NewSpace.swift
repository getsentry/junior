import Foundation

/// The fields of a Space to create (`createSpaceBodySchema`).
public struct NewSpace: Sendable {
  /// The longest values that `createSpace` takes, in UTF-16 code units as Zod
  /// counts.
  public static let nameMaxLength = 80
  public static let instructionsMaxLength = 2000

  public var name = ""
  public var instructions = ""
  public var visibility = ThreadVisibility.public
  /// Its root hands work to other Threads and checks each result.
  public var coordinator = false

  public init() {}

  public var isComplete: Bool { !trimmed(name).isEmpty }

  public var arguments: [String: JSONValue] {
    let instructions = trimmed(instructions)
    return [
      "name": .string(trimmed(name)), "instructions": instructions.isEmpty ? .null : .string(instructions),
      "visibility": .string(visibility.rawValue), "kind": .string(coordinator ? "lead" : "thread"),
    ]
  }

  /// Cut what is too long to save, as the web form's `maxLength` does.
  public mutating func limitLengths() {
    name = cut(name, to: Self.nameMaxLength)
    instructions = cut(instructions, to: Self.instructionsMaxLength)
  }

  private func trimmed(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

  private func cut(_ text: String, to length: Int) -> String {
    guard text.utf16.count > length else { return text }
    let end = text.utf16.index(text.startIndex, offsetBy: length)
    return String(text[..<text.rangeOfComposedCharacterSequence(at: end).lowerBound])
  }
}
