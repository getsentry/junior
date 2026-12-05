import JuniorComponents
import JuniorState
import SwiftUI

/// "Junior is working…" while a Turn runs.
struct WorkingRow: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    HStack(spacing: 8) {
      Spinner().foregroundStyle(Tokens.textMuted)
      Text("\(app.agentName) is working…").type(.sm).foregroundStyle(Tokens.textMuted)
    }
    .padding(.leading, 32)
    .padding(.vertical, 8)
    .accessibilityElement(children: .combine)
  }
}
