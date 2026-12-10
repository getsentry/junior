import JuniorKit
import SwiftUI

/// A reader's rating of one Junior Reply, as the dashboard's thumbs send it
/// (`ReplyRatingActions.tsx`).
public struct ReplyRating: Sendable {
  public enum Value: String, Sendable { case good, bad }

  public var value: Value
  public var conversationId: String
  public var messageId: String
  public var comment: String?
  /// Who rated it, so the team can follow up, as on the dashboard.
  public var reader: CurrentUser?

  public init(
    value: Value, conversationId: String, messageId: String, comment: String? = nil, reader: CurrentUser? = nil
  ) {
    self.value = value
    self.conversationId = conversationId
    self.messageId = messageId
    self.comment = comment
    self.reader = reader
  }
}

extension EnvironmentValues {
  /// Sends a Reply rating as Sentry user feedback. The app target sets it
  /// only when Sentry runs, so builds without a DSN show no thumbs.
  @Entry public var sendReplyRating: (@Sendable (ReplyRating) -> Void)? = nil
}
