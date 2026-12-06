import Foundation

public struct AutomationRun: Decodable, Sendable, Hashable {
  public var executedAt: Timestamp
  public var status: String
  public var error: String?
  public var conversationId: String?
}
