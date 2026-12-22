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
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          JuniorAvatar(size: 36)
        }
        DynamicIslandExpandedRegion(.trailing) {
          StatusSymbol(status: status)
            .font(.title2)
        }
        DynamicIslandExpandedRegion(.center) {
          VStack(alignment: .leading, spacing: 2) {
            ThreadTitle(state: context.state)
            Text(status.label)
              .font(.subheadline)
              .foregroundStyle(.secondary)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        DynamicIslandExpandedRegion(.bottom) {
          Reasoning(state: context.state)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
      } compactLeading: {
        ThreadTitle(state: context.state, font: .caption2.weight(.semibold), lineLimit: 2)
      } compactTrailing: {
        StatusSymbol(status: status)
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
  var font: Font = .headline
  var lineLimit = 1

  var body: some View {
    Text(state.title ?? "Junior")
      .font(font)
      .lineLimit(lineLimit)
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
  let symbol: String
  let tint: Color

  init(_ state: ThreadActivityAttributes.ContentState, stale: Bool) {
    let shown: (label: String, symbol: String, tint: Color) =
      switch state.status {
      case "working" where stale: ("No recent update", "clock.badge.questionmark.fill", .secondary)
      case "working": ("Working", "ellipsis.circle.fill", Self.accent)
      case "needs_input" where state.waitingOnYou == true:
        ("Waiting on you", "exclamationmark.circle.fill", .orange)
      case "needs_input": ("Needs input", "exclamationmark.circle.fill", .orange)
      case "failed": ("Failed", "xmark.circle.fill", .red)
      case "unreachable": ("Couldn't reach Junior", "wifi.exclamationmark", .secondary)
      case "stopped": ("Stopped", "stop.circle.fill", .secondary)
      default: ("Done", "checkmark.circle.fill", .green)
      }
    label = shown.label
    symbol = shown.symbol
    tint = shown.tint
  }
}
