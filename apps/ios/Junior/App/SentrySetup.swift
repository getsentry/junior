import Foundation
import JuniorKit
import Sentry

/// Starts the Sentry SDK when the build has a DSN. Only TestFlight builds get
/// one (`fastlane/Fastfile`), so local builds, CI, and UI tests send nothing.
func startSentry() {
  guard let dsn = Bundle.main.object(forInfoDictionaryKey: "SentryDSN") as? String, !dsn.isEmpty else { return }
  let build = AppBuild.current
  SentrySDK.start { options in
    options.dsn = dsn
    options.environment = build.channel ?? "development"
    // No App Hang reports. MetricKit, the SDK's replacement for them, stays off too.
    options.enableAppHangTracking = false
    options.tracesSampleRate = 1
    options.configureProfiling = { profiling in
      profiling.lifecycle = .trace
      profiling.sessionSampleRate = 0.1
    }
    // The default masks all text and images, so replays show no message text.
    options.sessionReplay.sessionSampleRate = 0.1
    options.sessionReplay.onErrorSampleRate = 1
    options.initialScope = { scope in
      if let commit = build.commit { scope.setTag(value: commit, key: "commit") }
      return scope
    }
  }
}

/// Sends a failed Junior call to Sentry, one issue per error case and call.
/// A no-op when `startSentry()` did not start the SDK.
func reportToSentry(_ error: JuniorAPIError, call: String) {
  _ = SentrySDK.capture(error: error) { scope in
    scope.setTag(value: call, key: "junior.call")
    scope.setFingerprint(["{{ default }}", call])
    scope.setContext(value: ["description": String(describing: error)], key: "junior_api")
  }
}
