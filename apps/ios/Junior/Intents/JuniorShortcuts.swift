import AppIntents

/// The App Shortcuts that show under Junior in Shortcuts, Siri, Spotlight,
/// and the Action Button's Shortcut list, with no setup.
struct JuniorShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: AskJuniorIntent(),
      phrases: ["Ask \(.applicationName)", "Start a \(.applicationName) conversation"],
      shortTitle: "Ask Junior",
      systemImageName: "mic")
    AppShortcut(
      intent: PromptJuniorIntent(),
      phrases: ["Prompt \(.applicationName)", "Give \(.applicationName) a prompt"],
      shortTitle: "Prompt Junior",
      systemImageName: "bubble.left")
  }
}
