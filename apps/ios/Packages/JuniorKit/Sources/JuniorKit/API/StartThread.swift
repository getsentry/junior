import Foundation

extension JuniorClient {
  /// Start a Thread with its first message (`createThread`),
  /// after the upload of its `files`. In a Space, `visibility` is the Space's.
  public func startThread(
    _ message: String, files: [AttachmentFile] = [], visibility: ThreadVisibility, spaceId: SpaceID? = nil,
    idempotencyKey: UUID
  ) async throws -> AcceptedMessage {
    let key = IdempotencyKey(rawValue: idempotencyKey.uuidString)
    var arguments: [String: JSONValue] = [
      "message": .string(String(message.prefix(32_000))), "visibility": .string(visibility.rawValue),
      "idempotencyKey": .string(key.rawValue),
    ]
    if let spaceId { arguments["spaceId"] = .string(spaceId.rawValue) }
    if !files.isEmpty {
      var ids: [JSONValue] = []
      for file in files { ids.append(.string(try await upload(file, threadId: nil, idempotencyKey: key).rawValue)) }
      arguments["uploadIds"] = .array(ids)
    }
    return try await call(.createThread, arguments, as: AcceptedMessage.self)
  }
}
