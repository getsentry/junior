import JuniorComponents
import JuniorState
import SwiftUI

/// "Junior is working…" while a Turn runs, over its latest reasoning, like
/// the dashboard's live step (`TranscriptLiveStep.tsx`).
struct WorkingRow: View {
  @Environment(AppModel.self) private var app
  var reasoning: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let reasoning {
        Text(reasoning)
          .type(.sm)
          .foregroundStyle(Tokens.textMuted)
          .lineLimit(3)
          // A new step replaces the text, so it fades in instead of jumping.
          .id(reasoning)
          .transition(.opacity)
      }
      HStack(spacing: 8) {
        Spinner().foregroundStyle(Tokens.textMuted)
        Text("\(app.agentName) is working…").type(.sm).foregroundStyle(Tokens.textMuted)
      }
    }
    .animation(.easeInOut(duration: 0.2), value: reasoning)
    .padding(.leading, 32)
    .padding(.vertical, 8)
    .accessibilityElement(children: .combine)
  }
}
