import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// Route `/inbox`: open Inbox items grouped as To do and FYI.
public struct InboxScreen: View {
  @Environment(AppModel.self) private var app
  @Environment(InboxModel.self) private var model
  @State private var collapsed: Set<String> = []
  @State private var atEnd = false

  public init() {}

  public var body: some View {
    @Bindable var model = model
    VStack(spacing: 0) {
      AppHeader(title: app.agentName)
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          Text("Inbox")
            .type(.lg, .medium, family: .display)
            .foregroundStyle(Tokens.text)
            .padding(.horizontal, 20)
            .padding(.top, 12)
            .padding(.bottom, 12)
            .accessibilityAddTraits(.isHeader)
          SearchField(placeholder: "Search items…", text: $model.query)
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
          filters
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
          list.padding(.horizontal, 12)
        }
      }
      // `model` is the local `@Bindable` above, so the closure captures its value.
      .edgePulls(
        top: .action("refresh") { [model] in await refresh(model) }, bottom: model.nextCursor == nil ? .end : nil)
    }
    .background(Tokens.surfacePanel)
    .toolbar(.hidden, for: .navigationBar)
    .task(id: app.inboxItemsVersion) { await refresh(model) }
    .task(id: model.filter) { await model.loadPins(app) }
    .task(id: model.query) {
      try? await Task.sleep(for: .milliseconds(250))
      if !Task.isCancelled { await model.load(app) }
    }
  }

  private func refresh(_ model: InboxModel) async {
    await model.load(app)
    await model.loadPins(app)
  }

  private var filters: some View {
    @Bindable var model = model
    let counts = model.counts
    return ScopeTabs(
      label: "Asks to show",
      tabs: InboxFilter.shown(selected: model.filter, counts: counts).map { filter -> ScopeTab<InboxFilter> in
        switch filter {
        case .other: ScopeTab(filter, label: "Other", icon: "ellipsis", count: counts[filter])
        case .prs: ScopeTab(filter, label: "PRs", icon: "git-pull-request", count: counts[filter])
        case .decisions:
          ScopeTab(filter, label: "Decisions", icon: "message-circle-question-mark", count: counts[filter])
        case .todos: ScopeTab(filter, label: "To-dos", icon: "list-todo", count: counts[filter])
        case .pinned: ScopeTab(filter, label: "Pinned", icon: "pin")
        case .all:
          ScopeTab(filter, label: "All", count: counts[filter] ?? (model.searching ? nil : app.inboxCount))
        }
      },
      selection: $model.filter)
  }

  private var emptyText: String {
    if model.searching { return "No items match" }
    switch model.filter {
    case .all: return "Nothing needs you"
    case .pinned where model.pinnedThreadIds?.isEmpty == true: return "Nothing pinned"
    default: return "Nothing left here"
    }
  }

  @ViewBuilder private var list: some View {
    let readingPins = model.filter == .pinned && model.pinnedThreadIds == nil
    if readingPins, model.pinsFailed {
      EmptyBox(text: "Could not load your pinned threads.") { Task { await model.loadPins(app) } }
    } else if model.loading || readingPins {
      VStack(alignment: .leading, spacing: 14) {
        ForEach(0..<4, id: \.self) { _ in
          VStack(alignment: .leading, spacing: 6) {
            Skeleton(width: 220, height: 14)
            Skeleton(width: 180, height: 12)
          }
          .padding(.leading, 34)
        }
      }
      .padding(.top, 12)
    } else if let error = model.error, model.items.isEmpty {
      EmptyBox(text: error.localizedDescription) { Task { await model.load(app) } }
    } else {
      let groups = model.groups
      if groups.isEmpty, model.nextCursor == nil {
        Text(emptyText)
          .type(.lg, .medium, family: .display)
          .foregroundStyle(Tokens.textMuted)
          .frame(maxWidth: .infinity)
          .padding(.vertical, 48)
      }
      ForEach(Array(groups.enumerated()), id: \.element.id) { index, group in
        let binding = Binding(
          get: { collapsed.contains(group.id) },
          set: { if $0 { collapsed.insert(group.id) } else { collapsed.remove(group.id) } })
        SectionHeading(title: group.title, count: group.items.count, collapsed: binding)
          .padding(.top, index == 0 ? 0 : 8)
        if !binding.wrappedValue {
          VStack(spacing: 2) {
            ForEach(group.items) { item in
              InboxRow(item: item)
            }
          }
        }
      }
      if model.error != nil, !model.items.isEmpty {
        Text("Could not refresh. Pull to try again.").type(.xs).foregroundStyle(Tokens.textMuted)
      }
      if model.nextCursor != nil {
        listEnd
      }
    }
  }

  /// The end of the list: reaching it reads the next page.
  private var listEnd: some View {
    Group {
      if model.moreFailed {
        Button("Could not load more items. Try again") { Task { await model.loadMore(app) } }
          .type(.xs)
          .foregroundStyle(Tokens.textMuted)
      } else {
        Spinner().foregroundStyle(Tokens.textMuted)
      }
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 16)
    .onScrollVisibilityChange { atEnd = $0 }
    // Runs again for each new cursor, so a short page that leaves the end
    // in view reads the next one too.
    .task(id: atEnd ? model.nextCursor : nil) {
      if atEnd, !model.moreFailed { await model.loadMore(app) }
    }
  }
}
