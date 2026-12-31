import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// Route `/conversations/:id`: header with its location and the menu, the
/// transcript pinned to the latest message, queued messages, and the composer.
public struct ThreadScreen: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  @Environment(\.showsSystemBack) private var showsSystemBack
  @State private var model: ThreadModel
  @State private var showDetails = false
  @State private var shareURL: URL?
  @State private var renaming: MCPThread?
  @State private var atBottom = true
  @State private var atTop = false
  /// The row at the top of the transcript, so loading earlier rows keeps it in place.
  @State private var topRow: MessageSeq?
  @State private var width: CGFloat = 0
  /// Counts the viewer's sends; each one shows the end of the transcript.
  @State private var sends = 0

  public init(threadId: ThreadID) {
    _model = State(initialValue: ThreadModel(threadId: threadId))
  }

  public var body: some View {
    VStack(spacing: 0) {
      header
      transcript
      // Sized before the transcript, so the composer can grow over it.
      ThreadComposer(model: model) { sends += 1 }.layoutPriority(1)
    }
    .background(Tokens.bg)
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
        renaming = model.thread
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
      Task { await model.write(.updateThread, ["title": .string(title)], as: RenameResult.self, app: app) }
    }
  }

  /// Room for the details panel beside a transcript at least 400pt wide;
  /// narrower screens get the sheet.
  private var detailsBeside: Bool { width >= 720 }

  @ViewBuilder private var details: some View {
    if let state = model.state {
      ThreadDetailsSheet(state: state) { showDetails = false }
    }
  }

  private var header: some View {
    AppHeader(title: model.thread?.title ?? "Thread", leading: .back) {
      menu
    } below: {
      LocationTag(thread: model.thread)
    }
  }

  private var menu: some View {
    Menu {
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
    } label: {
      Icon("ellipsis", size: 18)
        .foregroundStyle(Tokens.text)
        .frame(width: 36, height: 36)
        .contentShape(Rectangle())
    }
    .accessibilityLabel("Thread menu")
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
          VStack(spacing: 0) {
            if model.olderCursor != nil {
              earlierEnd
            }
            rows
          }
          .padding(.horizontal, 16)
          .padding(.top, 12)
          .readableWidth()
          .environment(\.knownObjects, KnownObjects(model.state?.linkedWork ?? []))
        }
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .scrollPosition(id: $topRow, anchor: .top)
        .edgePulls(
          top: model.olderCursor == nil ? .end : nil, bottom: .action("refresh") { await model.refresh(app) })
        .scrollDismissesKeyboard(.interactively)
        .onAppear { scrollToBottom(proxy, animated: false) }
        .onChange(of: model.rows.last?.id) { old, _ in
          // Follow new messages only for a reader at the end, not one reading back.
          if old == nil || atBottom { scrollToBottom(proxy, animated: old != nil) }
        }
        // As on the web: a reader who sends wants to see the message and the reply.
        .onChange(of: sends) { scrollToBottom(proxy, animated: true) }
        .onChange(of: model.state?.reasoning) {
          // New reasoning grows the working row; keep a reader at the end there.
          if atBottom { scrollToBottom(proxy, animated: true) }
        }
      }
    }
  }

  /// The rows. A plain stack: a lazy one estimates row heights and opens
  /// past the end of a transcript with tall rows.
  private var rows: some View {
    VStack(alignment: .leading, spacing: 4) {
      if model.rows.isEmpty, model.thread?.turnActive != true {
        Text("No messages yet.").type(.sm).foregroundStyle(Tokens.textMuted).padding(.leading, 32)
      }
      ForEach(model.rows) { row in
        switch row {
        case .message(let message):
          MessageRow(
            threadId: model.threadId, message: message, blocks: model.messageBlocks[message.seq],
            threadURL: model.thread?.url
          ) { question, answer in
            await model.answer(question, with: answer, app: app)
          }
        case .events(let seq, let count):
          EventsRow(threadURL: model.thread?.url, seq: seq, count: count)
        }
      }
      if model.thread?.turnActive == true {
        WorkingRow(reasoning: model.state?.reasoning)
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
    .scrollTargetLayout()
  }

  /// The top of a transcript with earlier messages: reaching it loads them.
  private var earlierEnd: some View {
    Spinner()
      .foregroundStyle(Tokens.textMuted)
      .frame(maxWidth: .infinity)
      .padding(.bottom, 12)
      .onScrollVisibilityChange { atTop = $0 }
      // Runs again for each new cursor, while the top stays in view.
      .task(id: atTop ? model.olderCursor : nil) {
        if atTop { await loadEarlier() }
      }
  }

  /// Load earlier messages and keep the reader on the row they were reading.
  private func loadEarlier() async {
    let reading = topRow ?? model.rows.first?.id
    // A change, so the write below scrolls even when the binding kept it.
    topRow = nil
    await model.loadEarlier(app)
    topRow = reading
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
