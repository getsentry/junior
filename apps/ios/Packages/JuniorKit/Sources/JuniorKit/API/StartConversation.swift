import Foundation

extension JuniorClient {
  /// Start a Conversation with its first message (`createThread`),
  /// after the upload of its `files`.
  public func startConversation(
    _ message: String, files: [AttachmentFile] = [], visibility: ConversationVisibility, idempotencyKey: UUID
  ) async throws -> AcceptedMessage {
    let key = idempotencyKey.uuidString
    var arguments: [String: JSONValue] = [
      "message": .string(String(message.prefix(32_000))), "visibility": .string(visibility.rawValue),
      "idempotencyKey": .string(key),
    ]
    if !files.isEmpty {
      var ids: [JSONValue] = []
      for file in files { ids.append(.string(try await upload(file, conversationId: nil, idempotencyKey: key))) }
      arguments["uploadIds"] = .array(ids)
    }
    return try await call("createThread", arguments, as: AcceptedMessage.self)
  }
}
