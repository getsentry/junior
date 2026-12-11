import Foundation

extension JSONDecoder {
  /// ISO 8601 dates with or without fractional seconds.
  public static var junior: JSONDecoder {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .custom { decoder in
      let container = try decoder.singleValueContainer()
      let text = try container.decode(String.self)
      if let date = Date.junior(text) { return date }
      throw DecodingError.dataCorruptedError(in: container, debugDescription: "Bad date \(text)")
    }
    // MCP names a Conversation a Thread. Read its keys as the models name them.
    decoder.keyDecodingStrategy = .custom { path in
      let key = path[path.count - 1]
      guard let renamed = threadKeys[key.stringValue] else { return key }
      return WireKey(stringValue: renamed)
    }
    return decoder
  }
}

/// The model key of each MCP key that says Thread.
private let threadKeys = [
  "thread": "conversation", "threads": "conversations", "threadId": "conversationId",
  "threadIds": "conversationIds", "rootThreadId": "rootConversationId", "lastThreadId": "lastConversationId",
  "parentThreadId": "parentConversationId",
]

private struct WireKey: CodingKey {
  var stringValue: String
  var intValue: Int? { nil }
  init(stringValue: String) { self.stringValue = stringValue }
  init?(intValue: Int) { nil }
}

extension Date {
  public static func junior(_ text: String) -> Date? {
    let fractional = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    let whole = Date.ISO8601FormatStyle()
    return (try? fractional.parse(text)) ?? (try? whole.parse(text))
  }
}

func describe(_ error: DecodingError) -> String {
  switch error {
  case .keyNotFound(let key, let context):
    return "Missing \(path(context.codingPath + [key]))."
  case .typeMismatch(let type, let context), .valueNotFound(let type, let context):
    return "Bad value at \(path(context.codingPath)), expected \(type)."
  case .dataCorrupted(let context):
    return "Bad value at \(path(context.codingPath))."
  @unknown default:
    return "\(error)"
  }
}

private func path(_ keys: [CodingKey]) -> String {
  keys.map { $0.intValue.map { "[\($0)]" } ?? ".\($0.stringValue)" }.joined().trimmingCharacters(in: ["."])
}
