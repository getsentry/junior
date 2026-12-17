import Foundation

public struct AutomationRun: Decodable, Sendable, Hashable {
  /// The result of a run, and an Automation's `lastRunStatus`.
  public struct Status: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let blocked = Self(rawValue: "blocked")
    public static let completed = Self(rawValue: "completed")
    public static let failed = Self(rawValue: "failed")
  }

  public var executedAt: ExecutedAt
  public var status: Status
  public var error: String?
  public var threadId: ThreadID?
}
