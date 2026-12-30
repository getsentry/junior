import Foundation
import JuniorKit
import Sentry

/// Starts the Sentry SDK when the build has a DSN, as the app does: only
/// TestFlight builds get one. The system starts the extension often and for
/// short times, and gives it little memory, so it reports crashes and errors
/// only: no sessions, which would count each start in release health, and no
/// traces, replays, or profiles.
func startSentry() {
  guard !SentrySDK.isEnabled,
    let dsn = Bundle.main.object(forInfoDictionaryKey: "SentryDSN") as? String, !dsn.isEmpty
  else { return }
  let build = AppBuild.current
  SentrySDK.start { options in
    options.dsn = dsn
    options.environment = build.channel ?? "development"
    options.dataCollection = .off
    options.enableAutoSessionTracking = false
    options.metrickit.enabledDiagnosticReports = []
    options.enableUIViewControllerTracing = false
    options.enableUserInteractionTracing = false
    options.initialScope = { scope in
      if let commit = build.commit { scope.setTag(value: commit, key: "commit") }
      scope.setTag(value: "widgets", key: "extension")
      return scope
    }
  }
}
