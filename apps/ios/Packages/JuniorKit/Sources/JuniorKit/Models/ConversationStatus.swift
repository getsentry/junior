import Foundation

/// The status of one Conversation, or the roll-up of its tree
/// (`conversationReportStatusSchema`).
public struct ConversationStatus: OpenEnum {
  public let rawValue: String
  public init(rawValue: String) { self.rawValue = rawValue }
  public static let needsInput = Self(rawValue: "needs_input")
  public static let working = Self(rawValue: "working")
  public static let done = Self(rawValue: "done")
  public static let failed = Self(rawValue: "failed")
  public static let stopped = Self(rawValue: "stopped")
  public static let idle = Self(rawValue: "idle")
}
