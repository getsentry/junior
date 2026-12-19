import AppIntents
import JuniorState
import SwiftUI
import UIKit
import UserNotifications

@main
struct JuniorApp: App {
  @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  @State private var app: AppModel
  /// The notification center holds its delegate weakly.
  @State private var notifications: NotificationResponder
  /// Across all windows: active while any window is in front.
  @Environment(\.scenePhase) private var scenePhase

  init() {
    let app = AppModel(reportError: reportToSentry, traceCall: traceInSentry)
    _app = State(initialValue: app)
    let notifications = NotificationResponder(app: app)
    _notifications = State(initialValue: notifications)
    UNUserNotificationCenter.current().delegate = notifications
    // App Intents share this sign-in and its client, so two clients never
    // spend the same single-use refresh token.
    AppDependencyManager.shared.add(dependency: app)
    startSentry()
    app.observeLiveActivities()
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
        .onChange(of: app.signedIn, initial: true) { _, signedIn in
          guard signedIn else { return }
          delegate.app = app
          Task { await app.registerForNotifications() }
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
          app.isActive = phase == .active
          if phase == .active { app.startTicking() } else { app.stopTicking() }
        }
    }
    .backgroundTask(.appRefresh(AppModel.liveActivityCheckTask)) { [app = app] in
      await app.checkLiveActivities()
    }
  }
}
