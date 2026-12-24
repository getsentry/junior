import ActivityKit
import Foundation

/// The Live Activity of one Thread's work, on the Lock Screen and in the
/// Dynamic Island. The app and the JuniorWidgets extension both compile
/// this file. Junior pushes `ContentState` while a Turn runs and when it ends
/// (`packages/junior/src/chat/notifications/live-activities/push.ts`), so its keys are the keys
/// of that push.
public struct ThreadActivityAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable, Sendable {
    /// A `threadReportStatusSchema` value, such as `working`.
    public var status: String
    /// The Thread's title, or until Junior names it, its automation's title
    /// or its first message. Nil when it has none of these yet.
    public var title: String?
    /// A short preview of the latest reasoning while Junior works. Nil from
    /// servers older than this field.
    public var reasoning: String?
    /// True while you have an open question from this Thread. Nil when
    /// nothing waits on you, and from servers older than this field.
    public var waitingOnYou: Bool?

    public init(status: String, title: String?, reasoning: String? = nil, waitingOnYou: Bool? = nil) {
      self.status = status
      self.title = title
      self.reasoning = reasoning
      self.waitingOnYou = waitingOnYou
    }
  }

  public var threadId: String

  public init(threadId: String) {
    self.threadId = threadId
  }
}
