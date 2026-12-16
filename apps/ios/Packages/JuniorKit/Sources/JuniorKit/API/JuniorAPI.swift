import Foundation

/// The API that a sign-in uses. A Junior with the REST API gets `rest`; an
/// older one gets `mcp`, its MCP server.
public enum JuniorAPI: String, Codable, Sendable {
  case rest, mcp
}
