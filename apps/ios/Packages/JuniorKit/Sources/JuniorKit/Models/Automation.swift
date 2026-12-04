import Foundation

/// One Automation (`mcpAutomationSchema`). Changes happen on the web.
public struct Automation: Decodable, Sendable, Hashable, Identifiable {
  public var id: String
  /// `scheduled` or `event`.
  public var kind: String
  public var title: String
  public var task: AutomationTask
  /// `active`, `blocked`, `paused`, or `completed`.
  public var status: String
  public var statusReason: String?
  /// The schedule, or the events and filters that start a run.
  public var trigger: String
  public var nextRunAt: Timestamp?
  /// Slack channel that gets the results.
  public var destination: String
  public var createdBy: String
  public var ownedByYou: Bool
  public var lastRunAt: Timestamp?
  /// `blocked`, `completed`, or `failed`.
  public var lastRunStatus: String?
  public var lastConversationId: String?
  public var url: String?
}
