import JuniorComponents
import JuniorState
import SwiftUI

/// Opens once after sign-in, before iOS has asked for the Microphone or
/// Speech Recognition: what Ask Junior does, and the permissions it needs.
/// With Not now, iOS asks the first time you dictate instead.
public struct VoiceOnboarding: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  @State private var asking = false

  public init() {}

  private static let seenKey = "voiceOnboardingSeen"

  /// True the first time it should open. It counts as seen as soon as it
  /// opens, so a second window does not open it too.
  public static func shouldOpen() -> Bool {
    let defaults = UserDefaults.standard
    guard !LaunchArgument.skipOnboarding.isOn, !defaults.bool(forKey: seenKey), VoicePermissions.undetermined
    else { return false }
    defaults.set(true, forKey: seenKey)
    return true
  }

  public var body: some View {
    VStack(spacing: 0) {
      ScrollView {
        VStack(spacing: 28) {
          VStack(spacing: 16) {
            Avatar(kind: .agent, size: 96)
            Text("Talk to \(app.agentName)")
              .type(.xxxl, .medium, family: .display)
              .foregroundStyle(Tokens.text)
              .accessibilityAddTraits(.isHeader)
            Text(
              "Press the Action Button or say “Ask \(app.agentName)” to Siri, then say what you need. \(app.agentName) starts a conversation with it."
            )
            .type(.base, lineHeight: 1.5)
            .foregroundStyle(Tokens.textMuted)
            .multilineTextAlignment(.center)
          }
          VStack(spacing: 0) {
            row("mic.fill", "Microphone", "Hears your message while you speak.")
            row("waveform", "Speech Recognition", "Turns what you say into text, on your iPhone when it can.")
              .hairline(.top, Tokens.borderSubtle)
          }
          .panelCard(radius: 10)
          Text(
            "To use the Action Button, open Settings › Action Button and choose Shortcut › \(app.agentName) › Ask \(app.agentName)."
          )
            .type(.xs, lineHeight: 1.625)
            .foregroundStyle(Tokens.textMuted)
            .multilineTextAlignment(.center)
        }
        .frame(maxWidth: 480)
        .padding(.horizontal, 24)
        .padding(.top, 48)
        .frame(maxWidth: .infinity)
      }
      VStack(spacing: 8) {
        Button(action: allow) {
          Text(asking ? "Asking…" : "Allow").frame(maxWidth: .infinity)
        }
        .buttonStyle(.dashboard(.primary))
        .disabled(asking)
        .accessibilityIdentifier("voice-onboarding-allow")
        Button { window.voiceOnboarding = false } label: {
          Text("Not now").frame(maxWidth: .infinity)
        }
        .buttonStyle(.dashboard(.ghost))
        .disabled(asking)
        .accessibilityIdentifier("voice-onboarding-skip")
      }
      .frame(maxWidth: 480)
      .padding(24)
    }
    .background(Tokens.bgElevated)
  }

  private func row(_ symbol: String, _ title: String, _ detail: String) -> some View {
    HStack(alignment: .top, spacing: 12) {
      Image(systemName: symbol)
        .font(.system(size: 16, weight: .medium))
        .foregroundStyle(Tokens.accent)
        .frame(width: 32, height: 32)
        .background(Tokens.surfaceHover, in: RoundedRectangle(cornerRadius: 8))
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(title).type(.sm, .semibold).foregroundStyle(Tokens.text)
        Text(detail).type(.sm, lineHeight: 1.5).foregroundStyle(Tokens.textMuted)
          .fixedSize(horizontal: false, vertical: true)
      }
      Spacer(minLength: 0)
    }
    .padding(16)
  }

  private func allow() {
    asking = true
    Task {
      _ = await VoicePermissions.request()
      window.voiceOnboarding = false
    }
  }
}
