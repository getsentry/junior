#if DEBUG
  import JuniorKit
  import SnapshotPreferences
  import SwiftUI

  /// Spike: the whole window shell over the built-in demo data, so a
  /// snapshot shows the navigation chrome and layout that the device gives
  /// it, such as iPhone Duo's outer display.
  @MainActor
  private func shell(_ path: String) -> some View {
    let app = AppModel(
      launch: LaunchOptions(server: JuniorServer.demo.baseURL, open: path, theme: .dark, accessToken: "demo"))
    return RootView(app: app, open: path)
      .environment(app)
      .preferredColorScheme(.dark)
      // Keep the screen's viewport, as a screenshot does.
      .snapshotExpansion(false)
  }

  #Preview("Conversations") { shell("/") }
  #Preview("Conversation") { shell("/conversations/slack:CQA123:1770003600.000200") }
  #Preview("Inbox") { shell("/inbox") }
#endif
