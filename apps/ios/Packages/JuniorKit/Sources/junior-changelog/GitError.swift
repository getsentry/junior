import Foundation

struct GitError: Error {
  let arguments: [String]
  let status: Int32
}
