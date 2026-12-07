import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// One transcript message (`TranscriptMessageShell.tsx`): 24pt avatar column,
/// name and time, and the Markdown body. The public API carries user and
/// assistant messages only, not tool calls.
struct MessageRow: View {
  @Environment(AppModel.self) private var app
  let message: MCPMessage
  /// Parsed body, when the caller keeps a cache; parsed here otherwise.
  var blocks: [MarkdownBlock]? = nil
  @State private var copied = false

  var body: some View {
    HStack(alignment: .top, spacing: 8) {
      avatar.padding(.top, 4)
      VStack(alignment: .leading, spacing: 8) {
        header
        if !message.text.isEmpty {
          MarkdownView(blocks: blocks ?? parseMarkdown(message.text), step: .base, color: Tokens.text)
        }
        if let attachments = message.attachments, !attachments.isEmpty {
          FlowRow(items: attachments.map(\.filename)) { name in
            TagChip(label: name, maxWidth: 220) { Icon("file-text", size: 12).foregroundStyle(Tokens.textMuted) }
          }
        }
        if message.isAssistant, !message.text.isEmpty {
          copyButton
        }
      }
      .padding(.vertical, 4)
    }
    .padding(.vertical, 6)
    .accessibilityElement(children: .contain)
  }

  private var copyButton: some View {
    Button {
      UIPasteboard.general.string = message.text
      copied = true
      Task {
        try? await Task.sleep(for: .seconds(2))
        copied = false
      }
    } label: {
      Icon(copied ? "check" : "copy", size: 14).frame(width: 32, height: 32).hitArea()
    }
    .accessibilityLabel(copied ? "Copied" : "Copy message")
    .buttonStyle(PressableStyle(radius: 6))
    .foregroundStyle(Tokens.textMuted)
    .padding(.leading, -9)
    .padding(.vertical, -6)
  }

  @ViewBuilder private var avatar: some View {
    if message.isAssistant { Avatar(kind: .agent) } else { Avatar(kind: .person(message.author)) }
  }

  private var header: some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Text(message.isAssistant ? app.agentName : message.author ?? "User")
        .type(.sm, .semibold)
        .foregroundStyle(message.isAssistant ? Tokens.accentText : Tokens.text)
      if let date = message.createdAt.date {
        Text(app.clock.messageTime(date)).type(.xs).foregroundStyle(Tokens.textMuted)
      }
    }
    .frame(minHeight: 24)
    .accessibilityElement(children: .combine)
  }
}
