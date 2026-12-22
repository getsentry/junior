import ActivityKit
import Foundation

/// The Live Activity of one Thread's work, on the Lock Screen and in the
/// Dynamic Island. The app and the JuniorWidgets extension both compile
/// this file. Junior pushes `ContentState` when a Turn ends
/// (`packages/junior/src/live-activities/registration.ts`), so its keys are
/// the keys of that push.
public struct ThreadActivityAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable, Sendable {
    /// A `threadReportStatusSchema` value, such as `working`.
    public var status: String
    /// Nil until Junior names the Thread.
    public var title: String?

    public init(status: String, title: String?) {
      self.status = status
      self.title = title
    }
  }

  public var threadId: String

  public init(threadId: String) {
    self.threadId = threadId
  }
}
