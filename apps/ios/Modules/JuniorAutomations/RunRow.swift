import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// One run: time and status, its error, and its Conversation.
struct RunRow: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  let run: AutomationRun

  var body: some View {
    Button {
      if let id = run.conversationId { window.path.append(.conversation(id)) }
    } label: {
      HStack(alignment: .top, spacing: 10) {
        Dot(color: color, size: 8).padding(.top, 5)
        VStack(alignment: .leading, spacing: 2) {
          Text(run.executedAt.date.map(app.clock.dateTimeWithZone) ?? run.executedAt.raw)
            .type(.sm, .medium).foregroundStyle(Tokens.text)
          Text(run.status.capitalized).type(.xs).foregroundStyle(color)
          if let error = run.error {
            Text(error).type(.xs).foregroundStyle(Tokens.textMuted).lineLimit(3)
          }
        }
        Spacer(minLength: 0)
        if run.conversationId != nil {
          Icon("chevron-right", size: 14).foregroundStyle(Tokens.textMuted).padding(.top, 3)
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 12)
      .contentShape(Rectangle())
    }
    .buttonStyle(PressableStyle(radius: 0, pressedFill: Tokens.fillSoft))
    .disabled(run.conversationId == nil)
    .accessibilityElement(children: .combine)
  }

  private var color: Color {
    switch run.status {
    case "completed": .palette(.emerald, 400)
    case "failed": .palette(.rose, 400)
    default: .palette(.amber, 400)
    }
  }
}
