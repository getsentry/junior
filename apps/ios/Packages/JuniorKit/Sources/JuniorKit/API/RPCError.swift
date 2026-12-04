import Foundation

struct RPCError: Decodable {
  var code: Int
  var message: String
}
