import ActivityKit
import SwiftUI
import WidgetKit

/// The work of one Thread: its title, its status, and its latest reasoning
/// while Junior works. A locked device hides the title and the reasoning.
struct ThreadLiveActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: ThreadActivityAttributes.self) { context in
      LockScreenView(state: context.state, stale: context.isStale)
    } dynamicIsland: { context in
      let status = ActivityStatus(context.state, stale: context.isStale)
      let rowHeight: CGFloat = 36
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          HStack(spacing: 8) {
            JuniorAvatar(size: rowHeight)
            Text(status.label)
              .font(.caption.weight(.semibold))
              .foregroundStyle(.secondary)
              .lineLimit(2)
              .minimumScaleFactor(0.8)
          }
        }
        DynamicIslandExpandedRegion(.trailing) {
          StatusSymbol(status: status)
            .font(.title2)
            .frame(height: rowHeight)
        }
        DynamicIslandExpandedRegion(.bottom) {
          VStack(alignment: .leading, spacing: 4) {
            ThreadTitle(state: context.state)
            Reasoning(state: context.state)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
      } compactLeading: {
        HStack(spacing: 4) {
          JuniorAvatar(size: 22)
          StatusSymbol(status: status)
        }
      } compactTrailing: {
        Text(status.shortLabel)
          .font(.caption.weight(.semibold))
          .foregroundStyle(status.tint)
          .lineLimit(1)
          .accessibilityHidden(true)
      } minimal: {
        StatusSymbol(status: status)
      }
      .keylineTint(ActivityStatus.accent)
    }
  }
}

/// The Lock Screen and the banner on devices with no Dynamic Island.
private struct LockScreenView: View {
  let state: ThreadActivityAttributes.ContentState
  let stale: Bool

  var body: some View {
    let status = ActivityStatus(state, stale: stale)
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 12) {
        JuniorAvatar(size: 40)
        VStack(alignment: .leading, spacing: 2) {
          ThreadTitle(state: state)
          Text(status.label)
            .font(.subheadline)
            .foregroundStyle(.secondary)
        }
        Spacer(minLength: 0)
        StatusSymbol(status: status)
          .font(.title2)
      }
      Reasoning(state: state)
    }
    .padding(16)
  }
}

private struct ThreadTitle: View {
  let state: ThreadActivityAttributes.ContentState

  var body: some View {
    Text(state.title ?? "Junior")
      .font(.headline)
      .lineLimit(1)
      .privacySensitive()
  }
}

private struct Reasoning: View {
  let state: ThreadActivityAttributes.ContentState

  var body: some View {
    if let reasoning = state.reasoning {
      Text(reasoning)
        .font(.footnote)
        .foregroundStyle(.secondary)
        .lineLimit(3)
        .privacySensitive()
    }
  }
}

private struct JuniorAvatar: View {
  let size: CGFloat

  var body: some View {
    Image("JuniorAvatar")
      .resizable()
      .frame(width: size, height: size)
      .clipShape(Circle())
  }
}

private struct StatusSymbol: View {
  let status: ActivityStatus

  var body: some View {
    Image(systemName: status.symbol)
      .foregroundStyle(status.tint)
      .accessibilityLabel(status.label)
  }
}

/// A status as the app's Thread rows name it, except that an open question
/// for you shows as "Waiting on you". Work with no update for the
/// time that Junior's Live Activity settings choose shows as stale, since
/// Junior may have stopped without a push, for example when a push failed.
private struct ActivityStatus {
  static let accent = Color(red: 0x75 / 255, green: 0x53 / 255, blue: 1)

  let label: String
  let shortLabel: String
  let symbol: String
  let tint: Color

  init(_ state: ThreadActivityAttributes.ContentState, stale: Bool) {
    let shown: (label: String, shortLabel: String, symbol: String, tint: Color) =
      switch state.status {
      case "working" where stale: ("No recent update", "No update", "clock.badge.questionmark.fill", .secondary)
      case "working": ("Working", "Working", "ellipsis.circle.fill", Self.accent)
      case "needs_input" where state.waitingOnYou == true:
        ("Waiting on you", "Waiting", "exclamationmark.circle.fill", .orange)
      case "needs_input": ("Needs input", "Waiting", "exclamationmark.circle.fill", .orange)
      case "failed": ("Failed", "Failed", "xmark.circle.fill", .red)
      case "unreachable": ("Couldn't reach Junior", "Unreachable", "wifi.exclamationmark", .secondary)
      case "stopped": ("Stopped", "Stopped", "stop.circle.fill", .secondary)
      default: ("Done", "Done", "checkmark.circle.fill", .green)
      }
    label = shown.label
    shortLabel = shown.shortLabel
    symbol = shown.symbol
    tint = shown.tint
  }
}

#Preview("Compact", as: .dynamicIsland(.compact), using: ThreadActivityAttributes(threadId: "preview")) {
  ThreadLiveActivity()
} contentStates: {
  ThreadActivityAttributes.ContentState.working
  ThreadActivityAttributes.ContentState.waitingOnYou
}

#Preview("Expanded", as: .dynamicIsland(.expanded), using: ThreadActivityAttributes(threadId: "preview")) {
  ThreadLiveActivity()
} contentStates: {
  ThreadActivityAttributes.ContentState.working
  ThreadActivityAttributes.ContentState.waitingOnYou
}

extension ThreadActivityAttributes.ContentState {
  fileprivate static let working = Self(
    status: "working", title: "Fix the flaky checkout test in CI",
    reasoning: "The test reads the cart before the write ends, so I will wait for the saved state first.")
  fileprivate static let waitingOnYou = Self(
    status: "needs_input", title: "Fix the flaky checkout test in CI", waitingOnYou: true)
}
