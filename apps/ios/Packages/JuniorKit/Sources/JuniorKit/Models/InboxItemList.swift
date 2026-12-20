import Foundation

public struct InboxItemList: Decodable, Sendable {
  public var items: [InboxItem]
  /// Set when more open items follow. Pass it as `cursor`.
  public var nextCursor: InboxCursor?
}
