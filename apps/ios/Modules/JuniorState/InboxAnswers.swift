import JuniorKit

/// How every surface answers a question: its card in a Thread, and the buttons
/// of its notification.
extension AppModel {
  /// Answer the question of an Inbox item, which closes the item.
  public func submitAnswer(_ answer: QuestionAnswer, to id: InboxItemID) async throws -> AnsweredItem {
    let arguments = answer.arguments(itemId: id)
    let item: AnsweredItem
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
