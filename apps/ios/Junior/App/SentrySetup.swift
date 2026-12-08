import Foundation
import JuniorKit
import JuniorState
import Sentry

/// Starts the Sentry SDK when the build has a DSN. Only TestFlight builds get
/// one (`fastlane/Fastfile`), so local builds, CI, and UI tests send nothing
/// unless the `SENTRY_DSN` launch variable sets one.
func startSentry() {
  let dsn = [LaunchEnvironment.sentryDSN.value, Bundle.main.object(forInfoDictionaryKey: "SentryDSN") as? String]
    .compactMap { $0 }.first { !$0.isEmpty }
  guard let dsn else { return }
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

/// Sends Reply ratings when Sentry runs (`startSentry`), else nil.
var replyRatingSender: (@Sendable (ReplyRating) -> Void)? {
  SentrySDK.isEnabled ? sendReplyRating : nil
}

/// Sends a Reply rating as Sentry user feedback, with the message and tags
/// of the dashboard's `sendFeedback`. It holds no Reply text.
private func sendReplyRating(_ rating: ReplyRating) {
  let label = rating.value == .good ? "Good reply" : "Bad reply"
  let tags = [
    "app.reply.rating": rating.value.rawValue,
    "gen_ai.conversation.id": rating.conversationId,
    "messaging.message.id": rating.messageId,
  ]
  let feedback = SentryFeedback(
    message: [label, rating.comment].compactMap { $0 }.joined(separator: ": "),
    name: rating.reader?.name,
    email: rating.reader?.email,
    source: .custom
  )
  // The Swift SDK takes no tags or scope with a feedback, so the tags go on
  // the scope only for this capture. Each of these calls runs synchronously.
  SentrySDK.configureScope { scope in
    for (key, value) in tags { scope.setTag(value: value, key: key) }
  }
  SentrySDK.capture(feedback: feedback)
  SentrySDK.configureScope { scope in
    for key in tags.keys { scope.removeTag(key: key) }
  }
}
