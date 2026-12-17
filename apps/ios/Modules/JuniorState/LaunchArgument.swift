import Foundation

/// The launch arguments the app reads. Each one is a flag, `-<rawValue>`:
/// passed means on. The Junior scheme lists each one, turned off
/// (`project.yml`), and the UI tests pass them. The debug menu can save one as
/// on, under its name in `UserDefaults`. The UI tests compile this file too,
/// so it imports only Foundation.
public enum LaunchArgument: String, CaseIterable, Sendable {
  /// Debug builds: delete the saved sign-in at launch.
  case signOut = "JuniorSignOut"
  /// Debug builds: sign in without the browser sheet. Only the mock server
  /// approves without one.
  case signInWithoutSheet = "JuniorSignInWithoutSheet"
  /// Test builds: turn off animations, so UI tests act on UI that has
  /// stopped moving. The UI tests pass it unless a test removes it.
  case disableAnimations = "JuniorDisableAnimations"
  /// Do not open the first-launch onboarding (`VoiceOnboarding`). The UI
  /// tests pass it unless a test removes it.
  case skipOnboarding = "JuniorSkipOnboarding"
  /// Debug builds: type a long draft into each composer that opens, a word
  /// at a time, to show how the composer grows without dictating.
  case typeDraft = "JuniorTypeDraft"
  /// Open Ask Junior at launch, as the Action button does.
  case askJunior = "JuniorAskJunior"

  /// The flag to put in `launchArguments`.
  public var flag: String { "-\(rawValue)" }

  /// Passed at launch, or saved as on.
  public var isOn: Bool {
    get { ProcessInfo.processInfo.arguments.contains(flag) || UserDefaults.standard.bool(forKey: rawValue) }
    nonmutating set { UserDefaults.standard.set(newValue, forKey: rawValue) }
  }
}
