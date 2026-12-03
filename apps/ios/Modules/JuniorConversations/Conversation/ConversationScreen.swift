import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// Route `/conversations/:id`: header with its location and the menu, the
/// transcript pinned to the latest message, queued messages, and the composer.
public struct ConversationScreen: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  @Environment(\.splitColumn) private var column
  @Environment(\.verticalBarEdge) private var verticalBarEdge
  @State private var model: ConversationModel
  @State private var showDetails = false
  @State private var shareURL: URL?
  @State private var renaming: MCPConversation?
  @State private var atBottom = true
  @State private var width: CGFloat = 0

  public init(conversationId: String) {
    _model = State(initialValue: ConversationModel(conversationId: conversationId))
  }

  public var body: some View {
    VStack(spacing: 0) {
      header
      transcript
      ConversationComposer(model: model)
    }
    // With vertical bars, the system Back replaces the header's. Its item
    // shows in the vertical bar, but the empty bar still takes the top inset,
    // so the header goes up into it.
    .ignoresSafeArea(.container, edges: showsSystemBack ? .top : [])
    .background(Tokens.bg)
    .toolbar(showsSystemBack ? .visible : .hidden, for: .navigationBar)
    .toolbarBackgroundVisibility(.hidden, for: .navigationBar)
    .inspector(isPresented: Binding(get: { showDetails && detailsBeside }, set: { showDetails = $0 })) {
      details
        .background(Tokens.bgElevated)
        .inspectorColumnWidth(min: 300, ideal: 340, max: 400)
    }
    // Measured around the panel, so opening it does not change where it shows.
    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    .task { await model.open(app) }
    .task(id: app.isActive) {
      // Follow every 2s while a Turn runs or messages wait, and every 15s
      // otherwise, only while the app is in front.
      while app.isActive, !Task.isCancelled {
        try? await Task.sleep(for: .seconds(model.isLive ? 2 : 15))
        guard !Task.isCancelled, model.state != nil else { continue }
        await model.refresh(app)
      }
    }
    .onChange(of: model.state != nil) { _, loaded in
      if loaded, window.openDetails {
        window.openDetails = false
        showDetails = true
      }
      if loaded, window.openRename {
        window.openRename = false
        renaming = model.conversation
      }
    }
    .sheet(isPresented: Binding(get: { showDetails && !detailsBeside }, set: { showDetails = $0 })) {
      details
        .presentationDetents([.fraction(0.85), .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Tokens.bgElevated)
    }
    .sheet(item: $shareURL) { url in
      ShareSheet(items: [url]).presentationDetents([.medium])
    }
    .onChange(of: app.savedTitleVersion) { model.state = model.state?.applying(app.savedTitle) }
    .renameAlert($renaming) { _, title in
      Task { await model.write("renameConversation", ["title": .string(title)], as: RenameResult.self, app: app) }
    }
  }

  private var showsSystemBack: Bool { verticalBarEdge != nil && column != .detailRoot }

  /// Room for the details panel beside a transcript at least 400pt wide;
  /// narrower screens get the sheet.
  private var detailsBeside: Bool { width >= 720 }

  @ViewBuilder private var details: some View {
    if let state = model.state {
      ConversationDetailsSheet(state: state) { showDetails = false }
    }
  }

  private var header: some View {
    AppHeader(
      title: model.conversation?.title ?? "Conversation", leading: .back, displayTitle: true,
      titleAlignment: .leading
    ) {
      menu
    } below: {
      LocationTag(conversation: model.conversation)
    }
  }

  private var menu: some View {
    Menu {
      Button("Conversation details", systemImage: "info.circle") { showDetails = true }
      if let url = model.conversation?.url.flatMap(URL.init(string:)) {
        Button("Share", systemImage: "square.and.arrow.up") { shareURL = url }
        Button("Open on the web", systemImage: "safari") { window.openLink(url.absoluteString) }
      }
      Button("Copy as Markdown", systemImage: "doc.on.doc") {
        UIPasteboard.general.string = model.markdown(agentName: app.agentName)
      }
      if let url = model.conversation?.locationUrl.flatMap(URL.init(string:)) {
        Link(destination: url) { Label("Open in Slack", systemImage: "arrow.up.right.square") }
      }
      Divider()
      if let conversation = model.conversation {
        let pinned = conversation.pinnedAt != nil
        if conversation.archivedAt == nil {
          Button(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash" : "pin") {
            Task { await model.write("pinConversation", ["pinned": .bool(!pinned)], as: PinResult.self, app: app) }
          }
        }
        Button("Rename", systemImage: "pencil") { renaming = conversation }
        Button("Unfollow", systemImage: "bell.slash") {
          Task {
            if await model.write(
              "setConversationSubscription", ["subscribed": false], as: SubscriptionResult.self, app: app)
            {
              window.path.removeLast()
            }
          }
        }
        let archived = conversation.archivedAt != nil
        Button(archived ? "Restore" : "Archive", systemImage: archived ? "arrow.uturn.backward" : "archivebox") {
          Task {
            // `lastSeenAt` is the exact value the viewer saw; newer activity wins.
            await model.write(
              "archiveConversation",
              [
                "archived": .bool(!archived), "lastSeenAt": .string(conversation.lastSeenAt.raw),
                "applyToChildren": true,
              ], as: ArchiveResult.self, app: app)
          }
        }
      }
      Button("App menu", systemImage: "line.3.horizontal") {
        withAnimation(.snappy(duration: 0.25)) { window.drawerOpen = true }
      }
    } label: {
      Icon("ellipsis", size: 18)
        .foregroundStyle(Tokens.text)
        .frame(width: 36, height: 36)
        .contentShape(Rectangle())
    }
    .accessibilityLabel("Conversation menu")
  }

  @ViewBuilder private var transcript: some View {
    if let error = model.error, model.state == nil {
      ScrollView {
        EmptyBox(text: error.localizedDescription) { Task { await model.open(app) } }
          .padding(16)
      }
      .frame(maxHeight: .infinity)
    } else if model.state == nil {
      TranscriptSkeleton().frame(maxHeight: .infinity, alignment: .top)
    } else {
      ScrollViewReader { proxy in
        ScrollView {
          // A plain stack: a lazy one estimates row heights and opens past
          // the end of a transcript with tall rows.
          VStack(alignment: .leading, spacing: 4) {
            if model.olderCursor != nil {
              EarlierButton(loading: model.loadingEarlier) { Task { await model.loadEarlier(app) } }
            }
            if model.messages.isEmpty, model.conversation?.turnActive != true {
              Text("No messages yet.").type(.sm).foregroundStyle(Tokens.textMuted).padding(.leading, 32)
            }
            ForEach(model.messages) { message in
              MessageRow(message: message, blocks: model.messageBlocks[message.seq])
                .id(message.seq)
            }
            if model.conversation?.turnActive == true {
              WorkingRow()
            }
            if let actionError = model.actionError {
              InlineError(text: actionError).padding(.leading, 32)
            }
            if model.refreshFailed {
              Text("Could not refresh. Retrying…").type(.xs).foregroundStyle(Tokens.textMuted).padding(.leading, 32)
            }
            // The web's scroller `pb-4` plus the row's own padding.
            Color.clear.frame(height: 28).id("bottom")
              .onScrollVisibilityChange { atBottom = $0 }
          }
          .padding(.horizontal, 16)
          .padding(.top, 12)
          .readableWidth()
        }
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .scrollDismissesKeyboard(.interactively)
        .onAppear { scrollToBottom(proxy, animated: false) }
        .onChange(of: model.messages.last?.seq) { old, _ in
          // Follow new messages only for a reader at the end, not one reading back.
          if old == nil || atBottom { scrollToBottom(proxy, animated: old != nil) }
        }
      }
    }
  }

  private func scrollToBottom(_ proxy: ScrollViewProxy, animated: Bool) {
    Task { @MainActor in
      // Let the rows lay out first.
      try? await Task.sleep(for: .milliseconds(50))
      if animated {
        withAnimation { proxy.scrollTo("bottom", anchor: .bottom) }
      } else {
        proxy.scrollTo("bottom", anchor: .bottom)
      }
    }
  }
}
