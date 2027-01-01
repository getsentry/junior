import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// The menu in the header of a Thread.
struct ThreadMenu: View {
  let model: ThreadModel
  @Binding var showDetails: Bool
  @Binding var shareURL: URL?
  @Binding var renaming: MCPThread?

  var body: some View {
    Menu {
      ThreadMenuItems(model: model, showDetails: $showDetails, shareURL: $shareURL, renaming: $renaming)
    } label: {
      Icon("ellipsis", size: 18)
        .foregroundStyle(Tokens.text)
        .frame(width: 36, height: 36)
        .contentShape(Rectangle())
    }
    .accessibilityLabel("Thread menu")
  }
}

/// Apart from the menu, so a preview can show them: a preview cannot open a menu.
private struct ThreadMenuItems: View {
  let model: ThreadModel
  @Binding var showDetails: Bool
  @Binding var shareURL: URL?
  @Binding var renaming: MCPThread?
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window

  var body: some View {
    Button("Thread details", systemImage: "info.circle") { showDetails = true }
    if let url = model.thread?.url.flatMap(URL.init(string:)) {
      Button("Share", systemImage: "square.and.arrow.up") { shareURL = url }
      Button("Open on the web", systemImage: "safari") { window.openLink(url.absoluteString) }
    }
    Button("Copy as Markdown", systemImage: "doc.on.doc") {
      UIPasteboard.general.string = model.markdown(agentName: app.agentName)
    }
    if let url = model.thread?.locationUrl.flatMap(URL.init(string:)) {
      Link(destination: url) { Label("Open in Slack", systemImage: "arrow.up.right.square") }
    }
    Divider()
    if let thread = model.thread {
      let pinned = thread.pinnedAt != nil
      if thread.archivedAt == nil {
        Button(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash" : "pin") {
          Task { await model.write(.pinThread, ["pinned": .bool(!pinned)], as: PinResult.self, app: app) }
        }
      }
      Button("Rename", systemImage: "pencil") { renaming = thread }
      Button("Leave", systemImage: "rectangle.portrait.and.arrow.right") {
        Task {
          if await model.write(.leaveThread, [:], as: LeaveResult.self, app: app) {
            window.path.removeLast()
          }
        }
      }
      if let detached = thread.deliveryPaused {
        Button(detached ? "Reattach to Slack" : "Detach from Slack", systemImage: detached ? "link" : "scissors") {
          Task {
            await model.write(
              .updateThread, ["deliveryPaused": .bool(!detached)], as: DeliveryResult.self, app: app)
          }
        }
      }
      let archived = thread.archivedAt != nil
      Button(archived ? "Restore" : "Archive", systemImage: archived ? "arrow.uturn.backward" : "archivebox") {
        Task {
          // `lastSeenAt` is the exact value the viewer saw; newer activity wins.
          await model.write(
            .archiveThreads,
            ArchiveResult.arguments(
              threadId: model.threadId, archived: !archived,
              lastSeenAt: thread.lastSeenAt),
            as: ArchiveResult.self, app: app, withThreadId: false)
        }
      }
    }
    Button("App menu", systemImage: "line.3.horizontal") {
      withAnimation(.snappy(duration: 0.25)) { window.drawerOpen = true }
    }
  }
}

#if DEBUG
  @MainActor private func items(slack: Bool, detached: Bool = false, _ scheme: ColorScheme = .dark) -> some View {
    let app = AppModel.preview
    let model = ThreadModel.preview(turnActive: false)
    model.state?.thread.url = "https://junior.example.com/conversations/preview"
    if slack {
      model.state?.thread.locationUrl = "https://example.slack.com/archives/C1/p1"
      model.state?.thread.deliveryPaused = detached
    }
    return VStack(alignment: .leading, spacing: 16) {
      ThreadMenuItems(
        model: model, showDetails: .constant(false), shareURL: .constant(nil), renaming: .constant(nil))
    }
    .buttonStyle(.plain)
    .foregroundStyle(Tokens.text)
    .padding(16)
    .frame(width: 260)
    .background(Tokens.surfaceRaised)
    .environment(app)
    .environment(WindowModel(app: app))
    .preferredColorScheme(scheme)
  }

  #Preview("Slack Thread", traits: .sizeThatFitsLayout) { items(slack: true) }
  #Preview("Slack Thread, light", traits: .sizeThatFitsLayout) { items(slack: true, .light) }
  #Preview("Detached", traits: .sizeThatFitsLayout) { items(slack: true, detached: true) }
  #Preview("Web Thread", traits: .sizeThatFitsLayout) { items(slack: false) }
#endif
