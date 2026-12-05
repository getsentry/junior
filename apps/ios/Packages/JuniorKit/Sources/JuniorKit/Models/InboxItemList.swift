import Foundation

public struct InboxItemList: Decodable, Sendable {
  public var items: [InboxItem]
  public var truncated: Bool
}
