import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// Route `/`: search, grouped Conversation cards, and the new-conversation
/// composer docked at the bottom (`ConversationWorkspace` stacked home).
public struct HomeScreen: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  @State private var model = HomeModel()
  @State private var archiveError: String?
  @State private var undo: MCPConversation?
  @State private var renaming: MCPConversation?
  @FocusState private var searchFocused: Bool
  @Environment(\.splitColumn) private var column

  public init() {}

  public var body: some View {
    VStack(spacing: 0) {
      AppHeader(title: app.agentName)
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
          if column == .list { NewConversationRow().padding(.bottom, 8) }
          SearchField(placeholder: "Search conversations…", text: $model.query)
            .focused($searchFocused)
            .padding(.bottom, 12)
          content
        }
        .padding(.horizontal, 16)
        .padding(.top, 16)
        .padding(.bottom, 12)
      }
      .scrollDismissesKeyboard(.interactively)
      .edgePulls(top: .action("refresh") { [model] in await model.load(app) })
      .overlay(alignment: .bottom) { toast }
      // Beside the list, the open pane has the composer.
      // Sized before the list, so the composer can grow over it.
      if column != .list { NewConversationComposer().layoutPriority(1) }
    }
    .background(Tokens.bg)
    .toolbar(.hidden, for: .navigationBar)
    .renameAlert($renaming) { row, title in rename(row, title) }
    .task(id: app.conversationsVersion) { await model.load(app) }
    .task(id: model.query) {
      // Debounce like the dashboard (250ms) before a server search.
      try? await Task.sleep(for: .milliseconds(250))
      if !Task.isCancelled { await model.load(app) }
    }
    .onChange(of: window.searchQuery, initial: true) { _, query in
      if let query {
        model.query = query
        window.searchQuery = nil
      }
    }
    .onChange(of: window.focusSearch, initial: true) { _, focus in
      if focus {
        searchFocused = true
        window.focusSearch = false
      }
    }
  }

  @ViewBuilder private var content: some View {
    if model.loading {
      HomeSkeleton()
    } else if let error = model.error, model.rows.isEmpty {
      EmptyBox(text: error.localizedDescription) { Task { await model.load(app) } }
    } else {
      let sections = model.sections(clock: app.clock)
      if sections.isEmpty {
        EmptyBox(text: "No conversations match this view.")
      }
      ForEach(sections) { section in
        let collapsed = Binding(
          get: { model.collapsed.contains(section.id) },
          set: { value in
            if value { model.collapsed.insert(section.id) } else { model.collapsed.remove(section.id) }
          })
        Section {
          if !collapsed.wrappedValue {
            VStack(spacing: 8) {
              ForEach(section.rows) { row in
                ConversationCard(
                  row: row, threadsExpanded: model.expandedThreads.contains(row.conversationId),
                  onArchive: { archive(row) }, onPin: { pin(row) }, onRename: { renaming = row },
                  onToggleThreads: { toggleThreads(row) })
              }
            }
          }
        } header: {
          SectionHeading(title: section.title, count: section.rows.count, collapsed: collapsed)
            .padding(.bottom, collapsed.wrappedValue ? 0 : 2)
            .background(Tokens.bg)
        } footer: {
          // Sections sit 20pt apart (`gap-5`).
          Color.clear.frame(height: 20)
        }
      }
      if model.refreshFailed {
        Text("Could not refresh. Pull to try again.").type(.xs).foregroundStyle(Tokens.textMuted)
      }
    }
  }

  @ViewBuilder private var toast: some View {
    if let undo {
      HStack(spacing: 12) {
        VStack(alignment: .leading, spacing: 2) {
          Text("Conversation archived").type(.sm, .medium).foregroundStyle(Tokens.text)
          Text(undo.title).type(.xs).foregroundStyle(Tokens.textMuted).lineLimit(1)
        }
        Spacer()
        Button("Undo") {
          let row = undo
          self.undo = nil
          Task {
            do {
              try await model.setArchived(row, archived: false, app: app)
            } catch {
              archiveError = (error as? JuniorAPIError)?.localizedDescription ?? "Could not restore."
            }
          }
        }
        .buttonStyle(.dashboard(.outline))
      }
      .padding(12)
      .background(Tokens.surfaceRaised, in: RoundedRectangle(cornerRadius: 10))
      .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Tokens.borderEmphasis))
      .padding(12)
      .transition(.move(edge: .bottom).combined(with: .opacity))
      .task(id: undo.conversationId) {
        try? await Task.sleep(for: .seconds(6))
        withAnimation { self.undo = nil }
      }
    } else if let archiveError {
      InlineError(text: archiveError)
        .padding(12)
        .background(Tokens.surfaceRaised, in: RoundedRectangle(cornerRadius: 10))
        .padding(12)
        .task {
          try? await Task.sleep(for: .seconds(4))
          self.archiveError = nil
        }
    }
  }

  /// Archive a row, or restore one that a search shows archived.
  private func archive(_ row: MCPConversation) {
    let archiving = row.archivedAt == nil
    Task {
      do {
        if archiving { withAnimation { undo = row } }
        try await model.setArchived(row, archived: archiving, app: app)
      } catch {
        withAnimation {
          undo = nil
          archiveError =
            (error as? JuniorAPIError)?.localizedDescription
            ?? (archiving ? "Could not archive." : "Could not restore.")
        }
      }
    }
  }
}

extension HomeScreen {
  private func toggleThreads(_ row: MCPConversation) {
    if model.expandedThreads.remove(row.conversationId) == nil { model.expandedThreads.insert(row.conversationId) }
  }

  private func pin(_ row: MCPConversation) {
    Task {
      do {
        try await model.setPinned(row, pinned: row.pinnedAt == nil, app: app)
      } catch {
        withAnimation { archiveError = (error as? JuniorAPIError)?.localizedDescription ?? "Could not pin." }
      }
    }
  }

  private func rename(_ row: MCPConversation, _ title: String) {
    Task {
      do {
        try await model.rename(row, title: title, app: app)
      } catch {
        withAnimation { archiveError = (error as? JuniorAPIError)?.localizedDescription ?? "Could not rename." }
      }
    }
  }
}
