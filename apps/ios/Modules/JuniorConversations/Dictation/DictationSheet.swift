import JuniorComponents
import JuniorState
import SwiftUI

/// Start a Conversation by voice, as the Ask Junior App Intent asks: the home
/// composer, which listens at once. A send, by Send, "send", or the end of
/// the countdown, goes on dictating in the new Conversation. Tap the text or
/// the mic to stop and fix a word first.
///
/// Shown in a full-screen cover, not a sheet: a sheet with the keyboard up
/// goes to its largest detent, and animates only between detents it already
/// has. Here the card sits on Junior or the keyboard and grows up, as the
/// docked composers do.
public struct DictationSheet: View {
  @Environment(WindowModel.self) private var window
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var dimmed = false

  public init() {}

  public var body: some View {
    ZStack(alignment: .bottom) {
      Color.black.opacity(dimmed ? 0.3 : 0)
        .ignoresSafeArea()
        .onTapGesture(perform: close)
        .accessibilityHidden(true)
      card
    }
    .presentationBackground(.clear)
    // The cover slides up, so only the dim fades in.
    .onAppear { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) { dimmed = true } }
  }

  private var card: some View {
    VStack(spacing: 0) {
      HStack {
        Text("What do you need?")
          .type(.lg, .semibold)
          .foregroundStyle(Tokens.text)
          .accessibilityAddTraits(.isHeader)
        Spacer()
        Button(action: close) {
          Icon("x", size: 16).foregroundStyle(Tokens.textMuted).frame(width: 36, height: 36)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressableStyle(radius: 6))
        .accessibilityLabel("Cancel")
      }
      .padding(.leading, 16)
      .padding(.trailing, 8)
      .padding(.vertical, 10)
      .hairline(.bottom, Tokens.borderSubtle)
      NewConversationComposer(docked: false, listens: true) {
        // A send that ends after you leave does not move the window.
        guard window.dictating else { return }
        window.dictating = false
        // The list. The composer then opens the Conversation when it sent
        // during dictation.
        window.go(.conversations)
      }
    }
    .background(
      Tokens.bgElevated
        .clipShape(UnevenRoundedRectangle(topLeadingRadius: 20, topTrailingRadius: 20))
        .ignoresSafeArea(edges: .bottom)
    )
    .readableWidth()
  }

  private func close() {
    dimmed = false
    window.dictating = false
  }
}
