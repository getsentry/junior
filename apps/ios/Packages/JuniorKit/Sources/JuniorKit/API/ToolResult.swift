import Foundation

struct ToolResult<Value: Decodable>: Decodable {
  struct Content: Decodable { var text: String? }
  var content: [Content]?
  var structuredContent: Value?
  var isError: Bool?
}
