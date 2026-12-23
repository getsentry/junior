import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// Route `/inbox?item=…` on a phone (`InboxItemView.tsx`): the item, its
/// question, and the Threads it came from. A question takes its answer here;
/// what else an item needs, such as Dismiss, happens on the web.
public struct InboxItemScreen: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  @Environment(InboxModel.self) private var inbox
  @Environment(\.backInHeader) private var backInHeader
  public let itemId: InboxItemID

  public init(itemId: InboxItemID) {
    self.itemId = itemId
  }
  @State private var item: InboxItem?
  @State private var titles: [ThreadID: String] = [:]
  @State private var error: JuniorAPIError?

  public var body: some View {
    VStack(spacing: 0) {
      // It names where Back goes, so it shows only with the Back.
      if backInHeader { AppHeader(title: "Inbox", leading: .back) }
      if let item {
        ScrollView {
          VStack(alignment: .leading, spacing: 20) {
            itemHeader(item)
            // A question's body can repeat its text.
            if !item.body.isEmpty, item.body != item.question {
              MarkdownView(blocks: parseMarkdown(item.body), step: .sm, color: Tokens.text)
            }
            if let question = cardQuestion(item) {
              QuestionCard(question: question, showsTitle: false, send: answer).id(question.itemId)
            }
            card(item)
            if !item.threadIds.isEmpty { threads(item) }
            if let next = inbox.next(after: item.id) {
              Button {
                window.path.removeLast()
                window.path.append(.inboxItem(next.id))
              } label: {
                HStack(spacing: 6) {
                  Text("Next: \(next.title)").lineLimit(1)
                  Icon("arrow-right", size: 14)
                }
                .type(.sm, .medium)
                .foregroundStyle(Tokens.text)
              }
              .buttonStyle(.plain)
              .frame(maxWidth: .infinity, alignment: .trailing)
            }
          }
          .padding(.horizontal, 16)
          .padding(.top, 16)
          .padding(.bottom, 24)
          .readableWidth()
        }
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await load() }
      } else if let error {
        EmptyBox(text: error.localizedDescription) { Task { await load() } }.padding(16)
        Spacer()
      } else {
        VStack(alignment: .leading, spacing: 8) {
          Skeleton(width: 60, height: 12)
          Skeleton(width: 260, height: 22)
          Skeleton(width: 200, height: 12)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        Spacer()
      }
    }
    .background(Tokens.bg)
    .task(id: itemId) { await load() }
  }

  private func load() async {
    do {
      let loaded = try await app.call(.getInboxItem, ["id": .string(itemId.rawValue)], as: InboxItem.self)
      item = loaded
      error = nil
      app.noteInboxItemRead(loaded.id)
      await loadTitles(loaded.threadIds)
    } catch let failure as JuniorAPIError {
      if item == nil { error = failure }
    } catch {}
  }

  /// The question that the card shows: one that you can answer, or a closed one.
  private func cardQuestion(_ item: InboxItem) -> MessageQuestion? {
    item.status == .open && !item.canAnswer ? nil : item.form
  }

  /// Send the answer. The first answer closes the item for everyone, so a
  /// failure reads it again: the card then shows an answer that came first.
  private func answer(_ answer: QuestionAnswer) async -> Bool {
    do {
      item = try await app.submitAnswer(answer, to: itemId)
      return true
    } catch {
      await load()
      return false
    }
  }

  /// Titles of the linked Threads that the viewer takes part in.
  private func loadTitles(_ ids: [ThreadID]) async {
    for id in ids.prefix(5) where titles[id] == nil {
      if let state = try? await app.call(.getThread, ["threadId": .string(id.rawValue)], as: ThreadState.self)
      {
        titles[id] = state.thread.title
      }
    }
  }

  private func itemHeader(_ item: InboxItem) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(item.title)
        .type(.xl, .medium, family: .display)
        .tracking(-0.5)
        .foregroundStyle(Tokens.text)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityAddTraits(.isHeader)
      HStack(spacing: 8) {
        HStack(spacing: 6) {
          Dot(color: item.status == .open ? Tokens.accent : Tokens.textMuted)
          Text(statusLabel(item))
            .type(.xs, .medium)
        }
        .foregroundStyle(item.status == .open ? Tokens.accent : Tokens.textMuted)
        if let date = item.createdAt.date {
          Text(app.clock.relative(date)).type(.xs).foregroundStyle(Tokens.textMuted)
        }
      }
    }
  }

  /// The subject, the assignees, and the web link. The question too, when no
  /// card shows it.
  private func card(_ item: InboxItem) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      if let question = item.question, cardQuestion(item) == nil {
        Text(question).type(.base, .medium).foregroundStyle(Tokens.text).fixedSize(horizontal: false, vertical: true)
      }
      if let subject = item.subject {
        let label = subject.label
        if let url = subject.url {
          Button {
            window.openLink(url)
          } label: {
            TagChip(label: label, maxWidth: 300, outbound: true) {
              Icon("link", size: 12).foregroundStyle(Tokens.textMuted)
            }
          }
          .buttonStyle(.plain)
        } else {
          TagChip(label: label, maxWidth: 300) { Icon("link", size: 12).foregroundStyle(Tokens.textMuted) }
        }
      }
      Text(assignees(item)).type(.xs).foregroundStyle(Tokens.textMuted)
      if let url = item.url {
        Button(webActionLabel(item)) {
          window.openLink(url)
        }
        .buttonStyle(.dashboard(item.canAct && cardQuestion(item) == nil ? .primary : .outline))
        .accessibilityIdentifier("answer-on-web")
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(16)
    .panelCard(radius: 10)
  }

  /// Like the dashboard's `inboxItemStatusLabel`. An action without a
  /// question, such as a To-do or an Automation alert, has nothing to answer.
  private func statusLabel(_ item: InboxItem) -> String {
    guard item.status == .open else { return item.status.rawValue.capitalized }
    if item.kind == .notice { return "Notice" }
    return item.question == nil ? "Waiting on you" : "Needs an answer"
  }

  private func webActionLabel(_ item: InboxItem) -> String {
    guard item.canAct, cardQuestion(item) == nil else { return "Open on the web" }
    if item.kind == .notice { return "Dismiss on the web" }
    return item.question == nil ? "Open on the web" : "Answer on the web"
  }

  private func assignees(_ item: InboxItem) -> String {
    if item.assignees.isEmpty { return "Anyone can answer." }
    return "For " + ListFormatter.localizedString(byJoining: item.assignees) + "."
  }

  private func threads(_ item: InboxItem) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("From").type(.xs, .semibold).foregroundStyle(Tokens.text).accessibilityAddTraits(.isHeader)
      ForEach(item.threadIds, id: \.self) { id in
        Button {
          window.path.append(.thread(id))
        } label: {
          HStack(spacing: 8) {
            Icon("message-square", size: 14).foregroundStyle(Tokens.textMuted)
            Text(titles[id] ?? "Thread").type(.sm, .medium).foregroundStyle(Tokens.text).lineLimit(1)
            Spacer(minLength: 0)
            Icon("chevron-right", size: 14).foregroundStyle(Tokens.textMuted)
          }
          .padding(12)
          .listCard()
          .contentShape(Rectangle())
        }
        .buttonStyle(PressableStyle(pressedFill: Tokens.fillSoft))
      }
    }
  }
}
