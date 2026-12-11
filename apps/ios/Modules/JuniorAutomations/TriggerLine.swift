import JuniorComponents
import JuniorKit
import SwiftUI

/// Trigger icon, trigger text, and destination.
struct TriggerLine: View {
  let automation: Automation

  var body: some View {
    HStack(spacing: 6) {
      Icon(automation.kind == "scheduled" ? "calendar-clock" : "zap", size: 13)
      Text(automation.trigger).lineLimit(1)
      Text("·").opacity(0.45)
      Text(automation.destination).lineLimit(1)
    }
    .type(.xs)
    .foregroundStyle(Tokens.textMuted)
  }
}
