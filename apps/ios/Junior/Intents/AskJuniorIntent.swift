import AppIntents
import JuniorState

/// Open the app and listen for a message that starts a private
/// Conversation. The App Shortcut puts it on the Action Button with no setup.
struct AskJuniorIntent: AppIntent {
  static let title: LocalizedStringResource = "Ask Junior"
  static let description = IntentDescription("Say a message to start a private conversation with Junior.")
  static let openAppWhenRun = true

  @Dependency private var app: AppModel

  @MainActor
  func perform() async throws -> some IntentResult {
    // Signed out, the app opens on Sign in instead.
    if app.signedIn { app.dictationRequested = true }
    return .result()
  }
}
