import Foundation
import JuniorKit

extension AppModel {
  /// Start a Conversation with its first message (`createConversation`),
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
      let ids = try await upload(files, conversationId: nil, idempotencyKey: key)
      arguments["uploadIds"] = .array(ids.map { .string($0) })
    }
    let accepted = try await call("createConversation", arguments, as: AcceptedMessage.self)
    didWrite()
    return accepted
  }
}
