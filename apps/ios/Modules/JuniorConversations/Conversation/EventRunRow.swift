import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// Show Event activity in the message rail, with the original text behind a disclosure.
struct EventRunRow: View {
  @Environment(AppModel.self) private var app
  let messages: [MCPMessage]
  let showsTimestamps: Bool
  @Binding var openRuns: Set<Int>
  @Binding var openDetails: Set<Int>

  var body: some View {
    if let first = messages.first {
      let count = messages.reduce(0) { $0 + ($1.eventSummaries?.count ?? 0) }
      if count == 1 {
        event(first, standalone: true)
      } else {
        let open = messages.contains { openRuns.contains($0.seq) }
        VStack(alignment: .leading, spacing: 0) {
          disclosure("\(count) events", icon: true, open: open) {
            // Match any member so loading older Events keeps this run open.
            if open { openRuns.subtract(messages.map(\.seq)) } else { openRuns.insert(first.seq) }
          }
          if open {
            VStack(alignment: .leading, spacing: 0) {
              ForEach(messages) { message in
                event(message, standalone: false)
              }
            }
            .padding(.leading, 32)
          }
        }
      }
    }
  }

  @ViewBuilder private func event(_ message: MCPMessage, standalone: Bool) -> some View {
    if let summaries = message.eventSummaries, let summary = summaries.first {
      let open = openDetails.contains(message.seq)
      let time = showsTimestamps ? message.createdAt.date : nil
      VStack(alignment: .leading, spacing: 0) {
        if summaries.count == 1 {
          disclosure(summary, icon: standalone, time: time, label: "Event: \(summary)", open: open) {
            toggleDetails(message.seq, standalone: standalone)
          }
        } else {
          ForEach(summaries.indices, id: \.self) { index in
            Text(verbatim: summaries[index]).type(.sm).foregroundStyle(Tokens.textMuted)
              .padding(.vertical, 2)
          }
          disclosure(open ? "Hide details" : "Show details", time: time, open: open) {
            toggleDetails(message.seq, standalone: false)
          }
        }
        if open {
          details(message)
            .padding(.leading, standalone ? 32 : 0)
        }
      }
    }
  }

  private func toggleDetails(_ seq: Int, standalone: Bool) {
    // If another Event joins an open single row, the new run starts open.
    if openDetails.remove(seq) != nil {
      if standalone { openRuns.remove(seq) }
    } else {
      openDetails.insert(seq)
      if standalone { openRuns.insert(seq) }
    }
  }

  private func disclosure(
    _ title: String, icon: Bool = false, time: Date? = nil, label: String? = nil, open: Bool,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 8) {
        if icon {
          Icon("webhook", size: 15)
            .foregroundStyle(Tokens.accentText)
            .frame(width: 24)
        }
        Text(verbatim: title).type(.sm, .medium)
        Icon("chevron-right", size: 12).rotationEffect(.degrees(open ? 90 : 0))
        Spacer(minLength: 0)
        if let time {
          Text(app.clock.messageTime(time)).type(.xs)
        }
      }
      .foregroundStyle(Tokens.textMuted)
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(PressableStyle(radius: 6))
    .accessibilityLabel(label ?? title)
    .accessibilityValue(open ? "Expanded" : "Collapsed")
  }

  private func details(_ message: MCPMessage) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      if !message.text.isEmpty {
        Text(verbatim: message.text)
          .type(.xs)
          .foregroundStyle(Tokens.textMuted)
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(10)
          .background(Tokens.surfacePanel, in: RoundedRectangle(cornerRadius: 8))
          .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Tokens.border))
      }
      if let attachments = message.attachments, !attachments.isEmpty {
        FlowRow(items: attachments.map(\.filename)) { name in
          TagChip(label: name, maxWidth: 220) { Icon("file-text", size: 12).foregroundStyle(Tokens.textMuted) }
        }
      }
    }
    .padding(.bottom, 6)
  }
}
