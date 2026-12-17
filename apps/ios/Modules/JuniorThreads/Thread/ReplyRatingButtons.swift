import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// Thumbs up and down under a Junior Reply (`ReplyRatingActions.tsx`). Good
/// sends after a short delay, so a mistaken tap can be undone. Bad asks for
/// an optional comment first. Each Reply sends at most one rating while its
/// transcript stays open.
struct ReplyRatingButtons: View {
  @Environment(AppModel.self) private var app
  let send: @Sendable (ReplyRating) -> Void
  let threadId: ThreadID
  let messageId: MessageID
  @State private var rating: ReplyRating.Value?
  @State private var sent = false
  @State private var pendingGood: Task<Void, Never>?
  @State private var askingComment = false
  @State private var comment = ""

  var body: some View {
    if !sent || rating == .good {
      button(.good, icon: "thumbs-up", label: "Good reply", action: toggleGood)
    }
    if !sent || rating == .bad {
      button(.bad, icon: "thumbs-down", label: "Bad reply") {
        guard !sent else { return }
        cancelGood()
        askingComment = true
      }
      .alert("What went wrong?", isPresented: $askingComment) {
        TextField("Optional", text: $comment)
        Button("Cancel", role: .cancel) {}
        Button("Send") { submit(.bad, comment: comment) }
      }
    }
  }

  private func button(
    _ value: ReplyRating.Value, icon: String, label: String, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Icon(icon, size: 14).frame(width: 32, height: 32).hitArea()
    }
    .accessibilityLabel(label)
    .accessibilityAddTraits(rating == value ? .isSelected : [])
    .buttonStyle(PressableStyle(radius: 6))
    .foregroundStyle(rating == value ? Tokens.accentText : Tokens.textMuted)
  }

  /// Good waits 5 seconds before it sends. A second tap clears it.
  private func toggleGood() {
    guard !sent else { return }
    if rating == .good {
      cancelGood()
      return
    }
    rating = .good
    pendingGood = Task {
      try? await Task.sleep(for: .seconds(5))
      guard !Task.isCancelled else { return }
      submit(.good, comment: "")
    }
  }

  private func cancelGood() {
    pendingGood?.cancel()
    pendingGood = nil
    if rating == .good { rating = nil }
  }

  private func submit(_ value: ReplyRating.Value, comment: String) {
    guard !sent else { return }
    rating = value
    sent = true
    let text = comment.trimmingCharacters(in: .whitespacesAndNewlines)
    send(
      ReplyRating(
        value: value, threadId: threadId, messageId: messageId, comment: text.isEmpty ? nil : text,
        reader: app.currentUser))
  }
}
