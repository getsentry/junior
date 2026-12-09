import Foundation
import JuniorKit

extension AppModel {
  /// Start a Conversation with its first message (`createConversation`).
  public func startConversation(
    _ message: String, visibility: ConversationVisibility, idempotencyKey: UUID
  ) async throws -> AcceptedMessage {
    let accepted = try await call(
      "createConversation",
      [
        "message": .string(String(message.prefix(32_000))), "visibility": .string(visibility.rawValue),
        "idempotencyKey": .string(idempotencyKey.uuidString),
      ], as: AcceptedMessage.self)
    didWrite()
    return accepted
  }
}
