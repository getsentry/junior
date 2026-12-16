import Foundation

/// The runs of one Automation (`listAutomationExecutions`), newest first.
public struct AutomationRunList: Decodable, Sendable {
  public var executions: [AutomationRun]
}
