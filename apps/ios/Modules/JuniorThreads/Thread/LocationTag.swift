import JuniorComponents
import JuniorKit
import SwiftUI

/// The Slack Location under the title, linked to the thread.
struct LocationTag: View {
  let thread: MCPThread?
  @Environment(\.showsSystemBack) private var showsSystemBack

  var body: some View {
    if let thread, let label = thread.locationLabel {
      HStack(spacing: 6) {
        if let url = thread.locationUrl.flatMap(URL.init(string:)) {
          Link(destination: url) { chip(label, thread, outbound: true) }
        } else {
          chip(label, thread, outbound: false)
        }
        Spacer(minLength: 0)
      }
      // Under the title: past the header's 40pt leading slot and its 8pt
      // spacing, unless the system Back in the vertical bar replaces it.
      .padding(.leading, showsSystemBack ? 12 : 60)
      .padding(.trailing, 12)
      // The web pulls the tags up under the title (`-mt-1.5 pb-0.5` in a
      // single `py-2` header).
      .padding(.top, -14)
      .padding(.bottom, 10)
    }
  }

  private func chip(_ label: String, _ thread: MCPThread, outbound: Bool) -> some View {
    TagChip(label: label, outbound: outbound) {
      if thread.surface == "slack" {
        PathIcon.slack(size: 12).foregroundStyle(Tokens.textMuted)
      } else {
        Icon("clock", size: 12).foregroundStyle(Tokens.textMuted)
      }
    }
  }
}
