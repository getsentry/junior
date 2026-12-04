import JuniorState
import SwiftUI
import UIKit

@main
struct JuniorApp: App {
  @State private var app = AppModel()
  /// Across all windows: active while any window is in front.
  @Environment(\.scenePhase) private var scenePhase

  init() {
    startSentry()
    if Self.animationsOff { UIView.setAnimationsEnabled(false) }
  }

  /// UI tests turn off UIKit and SwiftUI animations
  /// (`LaunchArgument.disableAnimations`).
  private static let animationsOff: Bool = {
    #if DEBUG
      LaunchArgument.disableAnimations.isOn
    #else
      false
    #endif
  }()

  var body: some Scene {
    WindowGroup {
      RootView(app: app)
        .environment(app)
        .preferredColorScheme(app.theme.colorScheme)
        .transaction { transaction in
          guard Self.animationsOff else { return }
          transaction.animation = nil
          transaction.disablesAnimations = true
        }
        .task { await app.refreshShell() }
        .onChange(of: scenePhase, initial: true) { _, phase in
          app.isActive = phase == .active
          if phase == .active { app.startTicking() } else { app.stopTicking() }
        }
    }
  }
}
