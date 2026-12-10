import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// Route `/inbox`: open Inbox items grouped as Needs you and FYI.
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
          list.padding(.horizontal, 12)
        }
      }
      // `model` is the local `@Bindable` above, so the closure captures its value.
      .edgePulls(
        top: .action("refresh") { [model] in await model.load(app) }, bottom: model.nextCursor == nil ? .end : nil)
    }
    .background(Tokens.surfacePanel)
    .toolbar(.hidden, for: .navigationBar)
    .task(id: app.inboxItemsVersion) { await model.load(app) }
    .task(id: model.query) {
      try? await Task.sleep(for: .milliseconds(250))
      if !Task.isCancelled { await model.load(app) }
    }
  }

  @ViewBuilder private var list: some View {
    if model.loading {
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
      if groups.isEmpty {
        Text(model.searching ? "No items match" : "Nothing needs you")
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
