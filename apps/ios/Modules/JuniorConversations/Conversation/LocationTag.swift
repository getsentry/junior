import JuniorComponents
import JuniorKit
import SwiftUI

/// The Slack Location under the title, linked to the thread.
struct LocationTag: View {
  let conversation: MCPConversation?
  @Environment(\.splitColumn) private var column
  @Environment(\.verticalBarEdge) private var verticalBarEdge

  var body: some View {
    if let conversation, let label = conversation.locationLabel {
      HStack(spacing: 6) {
        if let url = conversation.locationUrl.flatMap(URL.init(string:)) {
          Link(destination: url) { chip(label, conversation, outbound: true) }
        } else {
          chip(label, conversation, outbound: false)
        }
        Spacer(minLength: 0)
      }
      // Under the title: past the header's 40pt leading slot and its 8pt
      // spacing, unless the system Back in the vertical bar replaces it.
      .padding(.leading, verticalBarEdge != nil && column != .detailRoot ? 12 : 60)
      .padding(.trailing, 12)
      // The web pulls the tags up under the title (`-mt-1.5 pb-0.5` in a
      // single `py-2` header).
      .padding(.top, -14)
      .padding(.bottom, 10)
    }
  }

  private func chip(_ label: String, _ conversation: MCPConversation, outbound: Bool) -> some View {
    TagChip(label: label, outbound: outbound) {
      if conversation.surface == "slack" {
        PathIcon.slack(size: 12).foregroundStyle(Tokens.textMuted)
      } else {
        Icon("clock", size: 12).foregroundStyle(Tokens.textMuted)
      }
    }
  }
}
