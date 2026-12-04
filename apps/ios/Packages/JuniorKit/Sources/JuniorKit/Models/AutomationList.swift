import Foundation

public struct AutomationList: Decodable, Sendable {
  public var automations: [Automation]
  public var total: Int
}
