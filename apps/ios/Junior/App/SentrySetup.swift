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
    // No App Hang reports. MetricKit reports hangs from the system's own data.
    options.enableAppHangTracking = false
    options.enableMetricKit = true
    options.tracesSampleRate = 1
    // Screens trace as SwiftUI views (`sentryTrace`). View controller
    // transactions named every screen `Controller`.
    options.enableUIViewControllerTracing = false
    // UIKit's text selection and keyboard taps made most of these, and they
    // ran to the idle timeout. `traceInSentry` times the calls behind actions.
    options.enableUserInteractionTracing = false
    // Only TestFlight builds have a DSN, and they have few testers. Half of
    // the sessions get profiles and a full replay, to limit their overhead.
    options.configureProfiling = { profiling in
      profiling.lifecycle = .trace
      profiling.sessionSampleRate = 0.5
    }
    // The default masks all text and images, so replays show no message text.
    // Any error sample rate above 0 makes the other sessions record replay
    // into a buffer too, so only the sampled half records.
    options.sessionReplay.sessionSampleRate = 0.5
    options.sessionReplay.onErrorSampleRate = 0
    options.initialScope = { scope in
      if let commit = build.commit { scope.setTag(value: commit, key: "commit") }
      return scope
    }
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
    "gen_ai.conversation.id": rating.threadId.rawValue,
    "messaging.message.id": rating.messageId.rawValue,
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
