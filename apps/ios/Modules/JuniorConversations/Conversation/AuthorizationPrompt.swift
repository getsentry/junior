import JuniorComponents
import JuniorKit
import SwiftUI

/// A parked Turn waits for the viewer to connect an account.
struct AuthorizationPrompt: View {
  let authorization: PendingAuthorization

  var body: some View {
    HStack(spacing: 12) {
      Icon("lock-keyhole", size: 14).foregroundStyle(Tokens.accentText)
      Text("Connect to continue this conversation.")
        .type(.xs)
        .foregroundStyle(Tokens.text)
        .frame(maxWidth: .infinity, alignment: .leading)
      if let url = URL(string: authorization.url) {
        Link(destination: url) {
          Text(authorization.label)
        }
        .buttonStyle(.dashboard(.outline))
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(Tokens.accent.opacity(0.08), in: UnevenRoundedRectangle(topLeadingRadius: 8, topTrailingRadius: 8))
    .padding(.horizontal, 16)
  }
}
