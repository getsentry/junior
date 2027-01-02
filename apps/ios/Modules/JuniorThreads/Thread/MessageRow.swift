import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// One transcript message (`TranscriptMessageShell.tsx`): 24pt avatar column,
/// name and time, and the Markdown body. The public API carries user and
/// assistant messages and the agent's questions, not other tool calls.
struct MessageRow: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  @Environment(\.sendReplyRating) private var sendReplyRating
  @Environment(\.knownObjects) private var knownObjects
  let threadId: ThreadID
  let message: MCPMessage
  /// Parsed body, when the caller keeps a cache; parsed here otherwise.
  var blocks: [MarkdownBlock]? = nil
  /// The dashboard URL of the Thread, for "Copy link to message".
  var threadURL: String? = nil
  /// Sends the answer to one of the message's questions. False when it failed.
  let answer: @MainActor (MessageQuestion, QuestionAnswer) async -> Bool

  var body: some View {
    HStack(alignment: .top, spacing: 8) {
      avatar.padding(.top, 4)
      VStack(alignment: .leading, spacing: 8) {
        header
        if let questions = message.questions, !questions.isEmpty {
          ForEach(questions, id: \.itemId) { question in
            QuestionCard(question: question) { await answer(question, $0) }
          }
        } else if let change = message.questionChange {
          QuestionChangeView(change: change)
        } else if !message.displayText.isEmpty {
          MarkdownView(blocks: blocks ?? parseMarkdown(message.displayText), step: .base, color: Tokens.text)
        }
        if let attachments = message.attachments, !attachments.isEmpty {
          FlowRow(items: attachments.map(\.filename)) { name in
            TagChip(label: name, maxWidth: 220) { Icon("file-text", size: 12).foregroundStyle(Tokens.textMuted) }
          }
        }
        ForEach(knownObjects.cards(message.cards)) { work in ObjectRow(work) }
        if showsActions, !message.displayText.isEmpty || messageLink != nil || ratingSender != nil {
          actions
        }
      }
      .padding(.vertical, 4)
    }
    .padding(.vertical, 6)
    .accessibilityElement(children: .contain)
  }

  /// The icon row under a message (`MessageActions` on the web).
  private var actions: some View {
    HStack(spacing: 0) {
      if !message.displayText.isEmpty {
        CopyIconButton(icon: "copy", label: "Copy message", text: message.displayText)
      }
      if let messageLink {
        CopyIconButton(icon: "link", label: "Copy link to message", text: messageLink)
      }
      if let ratingSender {
        ReplyRatingButtons(send: ratingSender, threadId: threadId, messageId: message.messageId)
      }
    }
    .padding(.leading, -9)
    .padding(.vertical, -6)
  }

  /// A question card, an answer, or the files that Junior sent are not a Reply:
  /// nothing to copy, link, or rate.
  private var showsActions: Bool {
    message.questions?.isEmpty != false && message.questionChange == nil && !isOnlyFiles
  }

  private var isOnlyFiles: Bool {
    message.isAssistant && message.text.isEmpty && message.cards?.isEmpty != false
  }

  /// Only Junior's Replies get thumbs.
  private var ratingSender: (@Sendable (ReplyRating) -> Void)? {
    message.isAssistant ? sendReplyRating : nil
  }

  /// The dashboard opens a transcript at the message of `?message=<id>`.
  private var messageLink: String? {
    guard let threadURL, var components = URLComponents(string: threadURL) else { return nil }
    components.queryItems =
      (components.queryItems ?? []) + [URLQueryItem(name: "message", value: message.messageId.rawValue)]
    return components.string
  }

  @ViewBuilder private var avatar: some View {
    if message.isAssistant || message.from != nil {
      Avatar(kind: .agent)
    } else {
      Avatar(kind: .person(message.author, photo: message.authorAvatarUrl))
    }
  }

  private var header: some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      if let from = message.from {
        sender(from)
      } else {
        Text(message.isAssistant ? app.agentName : message.author ?? "User")
          .type(.sm, .semibold)
          .foregroundStyle(message.isAssistant ? Tokens.accentText : Tokens.text)
      }
      if let date = message.createdAt.date {
        Text(app.clock.messageTime(date)).type(.xs).foregroundStyle(Tokens.textMuted)
      }
    }
    .frame(minHeight: 24)
    .accessibilityElement(children: message.from == nil ? .combine : .contain)
  }

  /// Another agent's message, as the dashboard's `TranscriptAgentMessage`:
  /// "From <Thread>", or "<person> via <Thread>". The Thread opens on tap.
  private func sender(_ from: MessageSender) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 4) {
      Icon("arrow-down", size: 12).foregroundStyle(Tokens.textMuted).rotationEffect(.degrees(45))
      if let author = from.author {
        Text(author).type(.sm, .semibold).foregroundStyle(Tokens.text).lineLimit(1)
        Text("via").type(.sm).foregroundStyle(Tokens.textMuted)
      } else {
        Text("From").type(.sm).foregroundStyle(Tokens.textMuted)
      }
      if let thread = from.thread {
        Button {
          window.path.append(.thread(thread.threadId))
        } label: {
          Text(thread.title).type(.sm, .semibold).foregroundStyle(Tokens.accentText).lineLimit(1)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens the Thread")
      } else {
        Text("Thread").type(.sm, .semibold).foregroundStyle(Tokens.text)
      }
    }
  }
}

/// A 32pt icon button that copies text and shows a check for 2 seconds.
private struct CopyIconButton: View {
  let icon: String
  let label: String
  let text: String
  @State private var copied = false

  var body: some View {
    Button {
      UIPasteboard.general.string = text
      copied = true
      Task {
        try? await Task.sleep(for: .seconds(2))
        copied = false
      }
    } label: {
      Icon(copied ? "check" : icon, size: 14).frame(width: 32, height: 32).hitArea()
    }
    .accessibilityLabel(copied ? "Copied" : label)
    .buttonStyle(PressableStyle(radius: 6))
    .foregroundStyle(Tokens.textMuted)
  }
}

#if DEBUG
  @MainActor private func transcript(_ scheme: ColorScheme) -> some View {
    let app = AppModel.preview
    return VStack(alignment: .leading, spacing: 0) {
      ForEach(MCPMessage.previews) { MessageRow(threadId: "preview", message: $0, answer: { _, _ in true }) }
    }
    .padding(16)
    .background(Tokens.bg)
    .environment(app)
    .environment(WindowModel(app: app))
    .preferredColorScheme(scheme)
  }

  #Preview("Messages", traits: .sizeThatFitsLayout) { transcript(.dark) }
  #Preview("Messages, light", traits: .sizeThatFitsLayout) { transcript(.light) }
#endif
