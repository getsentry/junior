import Foundation

#if DEBUG
  /// Ends a request at its first redirect, so the response is the redirect.
  final class StopAtRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(
      _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
      newRequest request: URLRequest
    ) async -> URLRequest? {
      nil
    }
  }
#endif
