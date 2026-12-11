import Foundation

// Junior 0.341.0 renamed the MCP tools and keys from Conversation to Thread.
// This lets one build work with a server from before and after that release.
// Delete this file when every server the app supports runs 0.341.0 or later.

/// The name that a server before 0.341.0 gives `tool`, or nil when the name
/// did not change.
func conversationToolName(_ tool: String) -> String? {
  tool.contains("Thread") ? tool.replacingOccurrences(of: "Thread", with: "Conversation") : nil
}

/// `arguments` with each Thread key also under its Conversation name. MCP
/// drops input keys that a tool does not declare, so each server reads only
/// its own names.
func withConversationKeys(_ arguments: [String: JSONValue]) -> [String: JSONValue] {
  var result: [String: JSONValue] = [:]
  for (key, value) in arguments {
    let value = withConversationKeys(in: value)
    result[key] = value
    if let renamed = threadKeys[key] { result[renamed] = value }
  }
  return result
}

private func withConversationKeys(in value: JSONValue) -> JSONValue {
  switch value {
  case .object(let object): return .object(withConversationKeys(object))
  case .array(let array): return .array(array.map { withConversationKeys(in: $0) })
  default: return value
  }
}

/// Whether a tool error says that the server has no tool named `tool`.
func isUnknownTool(_ message: String, _ tool: String) -> Bool {
  message.hasSuffix("Tool \(tool) not found")
}
