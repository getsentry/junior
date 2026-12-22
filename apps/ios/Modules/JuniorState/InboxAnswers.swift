import JuniorKit

/// How every surface answers a question: its card in a Thread or the Inbox,
/// and the buttons of its notification.
extension AppModel {
  /// Answer the question of an Inbox item. Returns the item, which the answer
  /// closed.
  public func submitAnswer(_ answer: QuestionAnswer, to id: InboxItemID) async throws -> InboxItem {
    let arguments = answer.arguments(itemId: id)
    let item: InboxItem
    do {
      item = try await call(.actOnInboxItem, arguments)
    } catch JuniorAPIError.offline {
      // The first request after iOS suspended the app can use a connection
      // that has since closed, and URLSession does not resend a POST.
      // Junior accepts the same answer twice.
      item = try await call(.actOnInboxItem, arguments)
    }
    didWrite()
    return item
  }
}
