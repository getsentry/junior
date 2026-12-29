import JuniorKit
import Sentry

// The share extension compiles this file too (`project.yml`), so its calls
// trace, and its issues group, as the app's do.

/// The tag, span operation, and log attribute that name a Junior call.
private let juniorCallKey = "junior.call"

/// Sends a failed Junior call to Sentry, one issue per error case and call.
/// A no-op when `startSentry()` did not start the SDK.
func reportToSentry(_ error: JuniorAPIError, call: String) {
  _ = SentrySDK.capture(error: error) { scope in
    scope.setTag(value: call, key: juniorCallKey)
    scope.setFingerprint(["{{ default }}", call])
    scope.setContext(value: ["description": String(describing: error)], key: "junior_api")
  }
}

/// Times a Junior call as a `junior.call` span, in the current transaction
/// or in one of its own, and logs its outcome. Its headers make Junior's
/// spans and errors for the call children of this span. Tool errors and
/// offline calls make no issue, so the span and the logs are where they show.
/// A no-op when `startSentry()` did not start the SDK: v10 crashes when it
/// reads a span's baggage without options.
func traceInSentry(_ call: String) -> CallTrace {
  guard SentrySDK.isEnabled else { return CallTrace(headers: [:]) { _ in } }
  nonisolated(unsafe) let span =
    SentrySDK.span?.startChild(operation: juniorCallKey, description: call)
    ?? SentrySDK.startTransaction(name: call, operation: juniorCallKey)
  var headers = ["sentry-trace": span.toTraceHeader().value()]
  if let baggage = span.baggageHttpHeader() { headers["baggage"] = baggage }
  return CallTrace(headers: headers) { error in
    let attributes = [juniorCallKey: call]
    if let error, error is CancellationError {
      // A screen that went away stopped the call; it did not fail.
      span.finish(status: .cancelled)
    } else if let error {
      let message = "\(call) failed: \(String(describing: error))"
      span.setData(value: message, key: "error.message")
      span.finish(status: .internalError)
      SentrySDK.logger.warn(message, attributes: attributes)
    } else {
      span.finish(status: .ok)
      let message = "\(call) ok"
      SentrySDK.logger.info(message, attributes: attributes)
    }
  }
}
