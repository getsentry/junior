import Foundation

struct RPCEnvelope<Result: Decodable>: Decodable {
  var result: Result?
  var error: RPCError?
}
