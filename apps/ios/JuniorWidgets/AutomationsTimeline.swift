import AppIntents
import JuniorKit
import WidgetKit

/// The Automations widget has nothing to set up.
struct AutomationsWidgetIntent: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Automations"
}

struct AutomationsEntry: TimelineEntry, Sendable {
  enum Content: Sendable {
    case glance(AutomationGlance)
    case signedOut
    case unreachable
  }

  var date: Date
  var content: Content

  static let sample = AutomationsEntry(
    date: .now,
    content: .glance(
      AutomationGlance(
        total: 6, needsLook: 1,
        upcoming: [
          .init(id: "sample-1", title: "Morning bug digest", at: .now.addingTimeInterval(25 * 60)),
          .init(id: "sample-2", title: "Weekly release notes", at: .now.addingTimeInterval(5 * 3600)),
          .init(id: "sample-3", title: "Flaky test sweep", at: .now.addingTimeInterval(26 * 3600)),
        ])))
}

/// Reads your Automations with the app's sign-in (`widgetClient`). It reads
/// again soon after the next run, so the list moves on.
struct AutomationsTimeline: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> AutomationsEntry { .sample }

  func snapshot(for configuration: AutomationsWidgetIntent, in context: Context) async -> AutomationsEntry {
    context.isPreview ? .sample : await Self.read()
  }

  func timeline(for configuration: AutomationsWidgetIntent, in context: Context) async -> Timeline<AutomationsEntry> {
    let entry = await Self.read()
    var next = entry.date.addingTimeInterval(15 * 60)
    switch entry.content {
    case .glance(let glance):
      if let soonest = glance.upcoming.first?.at { next = min(next, soonest.addingTimeInterval(60)) }
    case .unreachable:
      next = entry.date.addingTimeInterval(5 * 60)
    case .signedOut:
      break
    }
    return Timeline(entries: [entry], policy: .after(next))
  }

  private static func read() async -> AutomationsEntry {
    guard let client = widgetClient() else { return AutomationsEntry(date: .now, content: .signedOut) }
    do {
      let list = try await client.call(
        .searchAutomations, ["scope": "mine", "pageSize": 100], as: AutomationList.self)
      return AutomationsEntry(date: .now, content: .glance(AutomationGlance(list.automations, now: .now)))
    } catch JuniorAPIError.signedOut {
      return AutomationsEntry(date: .now, content: .signedOut)
    } catch {
      return AutomationsEntry(date: .now, content: .unreachable)
    }
  }
}
