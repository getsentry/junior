import Foundation

public struct AutomationDetail: Decodable, Sendable {
  public var automation: Automation
  public var runs: [AutomationRun]
}
