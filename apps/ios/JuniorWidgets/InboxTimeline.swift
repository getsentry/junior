import AppIntents
import JuniorKit
import WidgetKit

/// The Inbox widget has nothing to set up.
struct InboxWidgetIntent: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Inbox"
}

/// What the Inbox widgets show at one time.
struct InboxEntry: TimelineEntry, Sendable {
  struct Waiting: Sendable, Identifiable {
    var id: InboxItemID
    var title: String
  }

  enum Content: Sendable {
    /// `waiting` holds the newest items that wait on you, at most three.
    case inbox(count: Int, waiting: [Waiting])
    case signedOut
    case unreachable
  }

  var date: Date
  var content: Content

  static let sample = InboxEntry(
    date: .now,
    content: .inbox(
      count: 5,
      waiting: [
        Waiting(id: "sample-1", title: "Approve the release branch cut?"),
        Waiting(id: "sample-2", title: "Review requested: Fix checkout retries"),
        Waiting(id: "sample-3", title: "Which region should the canary use?"),
      ]))
}

/// Reads the Inbox with the app's sign-in, as the share extension does.
/// The app also asks WidgetKit to reload when its Inbox count changes.
struct InboxTimeline: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> InboxEntry { .sample }

  func snapshot(for configuration: InboxWidgetIntent, in context: Context) async -> InboxEntry {
    context.isPreview ? .sample : await Self.read()
  }

  func timeline(for configuration: InboxWidgetIntent, in context: Context) async -> Timeline<InboxEntry> {
    let entry = await Self.read()
    var minutes = 15.0
    if case .unreachable = entry.content { minutes = 5 }
    return Timeline(entries: [entry], policy: .after(entry.date.addingTimeInterval(minutes * 60)))
  }

  private struct Count: Decodable, Sendable {
    var needsViewer: Int
  }

  private static func read() async -> InboxEntry {
    let store = KeychainCredentialStore()
    guard let server = store.load()?.server else { return InboxEntry(date: .now, content: .signedOut) }
    let client = JuniorClient(server: server, store: store, transport: server.isDemo ? DemoServer().transport : nil)
    do {
      let count = try await client.call(.countInboxItems, as: Count.self)
      let list = try await client.call(
        .searchInboxItems, ["limit": 10, "sort": "waiting"], as: InboxItemList.self)
      let waiting = list.items.filter(\.needsViewer).prefix(3).map { InboxEntry.Waiting(id: $0.id, title: $0.title) }
      return InboxEntry(date: .now, content: .inbox(count: count.needsViewer, waiting: waiting))
    } catch JuniorAPIError.signedOut {
      return InboxEntry(date: .now, content: .signedOut)
    } catch {
      return InboxEntry(date: .now, content: .unreachable)
    }
  }
}
