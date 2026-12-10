import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// A run of Event messages. The app shows no Event text, so the row only
/// links to the run in the dashboard transcript, which shows it.
struct EventsRow: View {
  @Environment(WindowModel.self) private var window
  let conversationURL: String?
  let seq: Int
  let count: Int

  var body: some View {
    Button {
      window.openLink(link)
    } label: {
      HStack(spacing: 4) {
        Text(count == 1 ? "View 1 event on the web" : "View \(count) events on the web").type(.xs, .medium)
        Icon("chevron-right", size: 12)
      }
      .foregroundStyle(Tokens.textMuted)
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(PressableStyle(radius: 6))
    .disabled(link == nil)
    .padding(.leading, 32)
  }

  /// The dashboard opens a transcript at the row of `?event=<seq>`.
  private var link: String? {
    guard let conversationURL, var components = URLComponents(string: conversationURL) else { return nil }
    components.queryItems = (components.queryItems ?? []) + [URLQueryItem(name: "event", value: String(seq))]
    return components.string
  }
}
