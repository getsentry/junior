import AppIntents
import Foundation
import JuniorKit
import JuniorState

/// Start a private Conversation through Siri, as Messages sends a text:
/// Siri asks for the message, reads it back, and sends it on a yes, with
/// the app in the background.
struct PromptJuniorIntent: AppIntent {
  static let title: LocalizedStringResource = "Prompt Junior"
  static let description = IntentDescription("Say a prompt, and Junior starts a private conversation with it.")
  // Junior acts as you, so a locked iPhone asks to unlock first.
  static let authenticationPolicy = IntentAuthenticationPolicy.requiresAuthentication

  @Parameter(title: "Prompt", requestValueDialog: "What’s your prompt for Junior?")
  var message: String

  @Dependency private var app: AppModel

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    guard app.signedIn else { throw PromptJuniorError.signedOut }
    try await requestConfirmation(actionName: .send, dialog: "Send “\(message)” to Junior?")
    _ = try await app.startConversation(message, visibility: .private, idempotencyKey: UUID())
    return .result(dialog: "Sent. Junior is on it.")
  }
}

enum PromptJuniorError: Error, CustomLocalizedStringResourceConvertible {
  case signedOut

  var localizedStringResource: LocalizedStringResource {
    switch self {
    case .signedOut: "Open Junior and sign in first."
    }
  }
}
