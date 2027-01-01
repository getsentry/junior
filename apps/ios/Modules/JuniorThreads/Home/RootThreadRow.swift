import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// Above a Space's Threads: opens its root Thread, which its list leaves out.
struct RootThreadRow: View {
  @Environment(WindowModel.self) private var window
  let space: Space

  var body: some View {
    Button {
      window.path = [.space(space), .thread(space.rootThreadId)]
    } label: {
      HStack(spacing: 8) {
        Icon("message-square", size: 15).foregroundStyle(Tokens.textMuted)
        Text("Root thread").type(.sm, .medium).foregroundStyle(Tokens.text)
        Spacer(minLength: 0)
        Icon("chevron-right", size: 14).foregroundStyle(Tokens.textMuted)
      }
      .padding(12)
      .listCard()
      .contentShape(RoundedRectangle(cornerRadius: 8))
    }
    .buttonStyle(PressableStyle(pressedFill: Tokens.fillSoft, scale: 0.99))
  }
}
