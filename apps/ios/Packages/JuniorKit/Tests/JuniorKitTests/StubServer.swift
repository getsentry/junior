import Foundation
import Testing
@testable import JuniorKit

/// Serves scripted responses to one URLSession and records the requests.
final class StubServer: URLProtocol, @unchecked Sendable {
  struct Request: Sendable {
    var url: URL
    var headers: [String: String]
    var body: Data
    var form: [String: String] {
      let text = String(decoding: body, as: UTF8.self)
      return Dictionary(
        uniqueKeysWithValues: text.split(separator: "&").map { pair in
          let parts = pair.split(separator: "=", maxSplits: 1).map { String($0).removingPercentEncoding ?? "" }
          return (parts[0], parts.count > 1 ? parts[1] : "")
        })
    }
  }

  private static let lock = NSLock()
  nonisolated(unsafe) private static var handler: (@Sendable (Request) -> (Int, String))?
  nonisolated(unsafe) private static var recorded: [Request] = []

  static func serve(_ handler: @escaping @Sendable (Request) -> (Int, String)) -> URLSession {
    lock.withLock {
      self.handler = handler
      recorded = []
    }
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [StubServer.self]
    return URLSession(configuration: configuration)
  }

  static var requests: [Request] { lock.withLock { recorded } }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}

  override func startLoading() {
    var body = request.httpBody ?? Data()
    if let stream = request.httpBodyStream {
      stream.open()
      var buffer = [UInt8](repeating: 0, count: 4096)
      while stream.hasBytesAvailable {
        let count = stream.read(&buffer, maxLength: buffer.count)
        if count <= 0 { break }
        body.append(buffer, count: count)
      }
      stream.close()
    }
    let recordedRequest = Request(
      url: request.url!, headers: request.allHTTPHeaderFields ?? [:], body: body)
    let handler = Self.lock.withLock {
      Self.recorded.append(recordedRequest)
      return Self.handler
    }
    let (status, text) = handler?(recordedRequest) ?? (500, "")
    let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Data(text.utf8))
    client?.urlProtocolDidFinishLoading(self)
  }
}
