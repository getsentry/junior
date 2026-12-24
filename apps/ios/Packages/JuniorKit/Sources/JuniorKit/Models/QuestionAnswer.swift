import Foundation

/// What a person picked and typed on a question card, before and as it is
/// sent.
public struct QuestionAnswer: Sendable, Hashable {
  private var values: [QuestionFieldID: [String]] = [:]
  /// The "Additional notes", also for an answer that no choice fits.
  public var note = ""

  public init() {}

  /// The picked choices of a field, or its typed text.
  public subscript(field: QuestionFieldID) -> [String] {
    get { values[field] ?? [] }
    set { values[field] = newValue }
  }

  /// Pick a choice, or clear it when it is picked. A field that takes one
  /// choice drops the one before.
  public mutating func toggle(_ option: String, in field: MessageQuestion.Field) {
    if self[field.id].contains(option) {
      self[field.id].removeAll { $0 == option }
    } else if field.multiple == true {
      self[field.id].append(option)
    } else {
      self[field.id] = [option]
    }
  }

  /// The values to send: trimmed, without the fields that have no answer.
  var filled: [QuestionFieldID: [String]] {
    values.compactMapValues { values in
      let kept = values.map(trimmed).filter { !$0.isEmpty }
      return kept.isEmpty ? nil : kept
    }
  }

  var filledNote: String? {
    let text = trimmed(note)
    return text.isEmpty ? nil : text
  }

  /// How many fields have an answer.
  public var count: Int { filled.count }

  /// The server refuses an answer with no value and no note.
  public var isEmpty: Bool { filled.isEmpty && filledNote == nil }

  /// The arguments of `RESTRoute.actOnInboxItem` that send this answer.
  public func arguments(itemId: InboxItemID) -> [String: JSONValue] {
    let values = filled.map { ($0.key.rawValue, JSONValue.array($0.value.map(JSONValue.string))) }
    var answer: [String: JSONValue] = ["values": .object(Dictionary(uniqueKeysWithValues: values))]
    if let filledNote { answer["other"] = .string(filledNote) }
    return ["id": .string(itemId.rawValue), "action": "submit", "answer": .object(answer)]
  }
}

private func trimmed(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
