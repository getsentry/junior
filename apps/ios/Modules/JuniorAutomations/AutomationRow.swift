import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

struct AutomationRow: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  let automation: Automation

  var body: some View {
    Button {
      window.path = [.automation(automation.id)]
    } label: {
      HStack(alignment: .center, spacing: 24) {
        VStack(alignment: .leading, spacing: 4) {
          Text(automation.title)
            .type(.base, .medium, family: .display)
            .foregroundStyle(Tokens.text)
            .lineLimit(1)
          TriggerLine(automation: automation)
          if let reason = automation.statusReason {
            Text(reason)
              .type(.xs)
              .foregroundStyle(automation.status == "blocked" ? Color.palette(.amber, 300) : Tokens.textMuted)
              .fixedSize(horizontal: false, vertical: true)
              .padding(.top, 2)
          } else if automation.lastRunStatus == "failed" {
            Text("The last run failed.").type(.xs).foregroundStyle(Color.palette(.rose, 300)).padding(.top, 2)
          }
        }
        .opacity(automation.status == "paused" || automation.status == "completed" ? 0.6 : 1)
        .frame(maxWidth: .infinity, alignment: .leading)
        VStack(alignment: .trailing, spacing: 4) {
          Text(statusLine).foregroundStyle(Tokens.text)
          Text(automation.lastRunAt?.date.map { "Ran \(app.clock.relative($0))" } ?? "Never run")
            .foregroundStyle(Tokens.textMuted)
        }
        .type(.xs)
        .multilineTextAlignment(.trailing)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 12)
      .background(selected ? Tokens.fillHover : .clear)
      .contentShape(Rectangle())
    }
    .buttonStyle(PressableStyle(radius: 0, pressedFill: Tokens.fillSoft))
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  /// Open beside the list.
  private var selected: Bool { window.path.first == .automation(automation.id) }

  private var statusLine: String {
    switch automation.status {
    case "paused": return "Paused"
    case "blocked": return "Blocked"
    case "completed": return "No future runs"
    default:
      if automation.kind == "event" { return "Listening" }
      return automation.nextRunAt?.date.map { "Next \(app.clock.relative($0))" } ?? "No next run"
    }
  }
}
