import Foundation
import JuniorKit
import Sentry

/// Starts the Sentry SDK when the build has a DSN, as the app does: only
/// TestFlight builds get one. The system can reuse the extension's process
/// for the next share, so it starts the SDK only once. An extension gets far
/// less memory than the app, so it sends no replays or profiles.
func startSentry() {
  guard !SentrySDK.isEnabled,
    let dsn = Bundle.main.object(forInfoDictionaryKey: "SentryDSN") as? String, !dsn.isEmpty
  else { return }
  let build = AppBuild.current
  SentrySDK.start { options in
    options.dsn = dsn
    options.environment = build.channel ?? "development"
    options.dataCollection = .off
    options.metrickit.enabledDiagnosticReports = []
    options.tracesSampleRate = 1
    // As in the app: `traceInSentry` times Junior calls, and the automatic
    // view controller and tap transactions add only noise.
    options.enableUIViewControllerTracing = false
    options.enableUserInteractionTracing = false
    options.initialScope = { scope in
      if let commit = build.commit { scope.setTag(value: commit, key: "commit") }
      return scope
    }
  }
}
