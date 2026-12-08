import AppIntents
import JuniorKit
import JuniorState

/// Start a private Conversation from Shortcuts, Siri, or the Action Button,
/// without opening the app. After a Dictate Text action, one press of the
/// Action Button sends what you say.
struct StartConversationIntent: AppIntent {
  static let title: LocalizedStringResource = "Ask Junior"
  static let description = IntentDescription("Start a private conversation with Junior.")
  // It sends as you, so a locked device asks for Face ID first.
  static let authenticationPolicy = IntentAuthenticationPolicy.requiresAuthentication

  @Parameter(
    title: "Message", inputOptions: String.IntentInputOptions(multiline: true),
    requestValueDialog: "What do you need?")
  var message: String

  @Dependency private var app: AppModel

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    guard app.signedIn else { throw StartConversationError("Open \(app.agentName) and sign in first.") }
    let text = message.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { throw $message.needsValueError() }
    do {
      _ = try await app.call(
        "createConversation",
        [
          "message": .string(String(text.prefix(32_000))),
          "visibility": .string(ConversationVisibility.private.rawValue),
          "idempotencyKey": .string(UUID().uuidString),
        ], as: AcceptedMessage.self)
    } catch {
      throw StartConversationError(
        (error as? JuniorAPIError)?.localizedDescription ?? "Message failed to send. Try again.")
    }
    app.didWrite()
    return .result(dialog: "Sent to \(app.agentName).")
  }
}

/// A failure that Shortcuts shows as its message.
struct StartConversationError: Error, CustomLocalizedStringResourceConvertible {
  let localizedStringResource: LocalizedStringResource

  init(_ message: String) {
    localizedStringResource = "\(message)"
  }
}
