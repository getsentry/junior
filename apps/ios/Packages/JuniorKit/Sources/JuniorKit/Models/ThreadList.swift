import Foundation

public struct ThreadList: Decodable, Sendable {
  public var threads: [MCPThread]
}
