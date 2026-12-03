import JuniorState
import SwiftUI

@main
struct JuniorApp: App {
  @State private var app = AppModel()
  /// Across all windows: active while any window is in front.
  @Environment(\.scenePhase) private var scenePhase

  init() {
    startSentry()
  }

  var body: some Scene {
    WindowGroup {
      RootView(app: app)
        .environment(app)
        .preferredColorScheme(app.theme.colorScheme)
        .task { await app.refreshShell() }
        .onChange(of: scenePhase, initial: true) { _, phase in
          app.isActive = phase == .active
          if phase == .active { app.startTicking() } else { app.stopTicking() }
        }
    }
  }
}

extension URL: @retroactive Identifiable {
  public var id: String { absoluteString }
}
