import AppIntents
import JuniorState
import SwiftUI
import UIKit

@main
struct JuniorApp: App {
  @State private var app: AppModel
  /// Across all windows: active while any window is in front.
  @Environment(\.scenePhase) private var scenePhase

  init() {
    let app = AppModel(reportError: reportToSentry)
    _app = State(initialValue: app)
    // App Intents share this sign-in and its MCP client, so two clients never
    // spend the same single-use refresh token.
    AppDependencyManager.shared.add(dependency: app)
    startSentry()
    #if TESTING
      if Self.animationsOff { UIView.setAnimationsEnabled(false) }
    #endif
  }

  #if TESTING
    /// UI tests turn off UIKit and SwiftUI animations
    /// (`LaunchArgument.disableAnimations`).
    private static let animationsOff = LaunchArgument.disableAnimations.isOn
  #endif

  var body: some Scene {
    WindowGroup {
      RootView(app: app)
        .environment(app)
        .environment(\.sendReplyRating, replyRatingSender)
        .preferredColorScheme(app.theme.colorScheme)
        #if TESTING
          .transaction { transaction in
            guard Self.animationsOff else { return }
            transaction.animation = nil
            transaction.disablesAnimations = true
          }
        #endif
        .task { await app.refreshShell() }
        .onChange(of: scenePhase, initial: true) { old, phase in
          app.isActive = phase == .active
          if phase == .active { app.startTicking() } else { app.stopTicking() }
          // Back in front: the server may have deployed since. The launch
          // load above covers the first activation.
          if phase == .active, old != .active { Task { await app.refreshShell() } }
        }
    }
  }
}
