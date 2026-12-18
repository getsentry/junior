import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI
import UIKit

/// Settings (`SettingsPage.tsx` General), over the window: the theme,
/// dictation, done Threads, and the Junior this app is signed in to.
public struct SettingsScreen: View {
  @Environment(AppModel.self) private var app
  private let close: () -> Void
  @State private var archiving = false
  @State private var archiveResult: String?
  @State private var logsResult: String?
  @State private var debugMenu = false
  @State private var liveActivitySettings: LiveActivitySettings?
  @State private var liveActivityError: String?

  /// The seconds without new words before dictation sends by itself.
  private static let countdownRange = 1...15

  public init(close: @escaping () -> Void) {
    self.close = close
  }

  public var body: some View {
    @Bindable var app = app
    VStack(spacing: 0) {
      HStack {
        Text("Settings")
          .type(.lg, .semibold)
          .foregroundStyle(Tokens.text)
          .accessibilityAddTraits(.isHeader)
        Spacer()
        // The drawer's close button.
        Button(action: close) {
          Icon("x", size: 20)
            .foregroundStyle(Tokens.text)
            .frame(width: 40, height: 40)
        }
        .buttonStyle(PressableStyle())
        .accessibilityLabel("Close Settings")
      }
      .padding(.leading, 16)
      .padding(.trailing, 4)
      .padding(.vertical, 8)
      .hairline(.bottom, Tokens.borderSubtle)
      ScrollView {
        VStack(alignment: .leading, spacing: 24) {
          ThemeRow(theme: $app.theme)
            .padding(.horizontal, 8)
            .panelCard(radius: 10)
          card(
            "Dictation",
            description: app.sendsAfterCountdown
              ? "After you stop speaking, Junior automatically sends the prompt."
              : "While you dictate, say “send” to send."
          ) {
            Toggle(isOn: $app.sendsAfterCountdown) {
              Text("Send after a pause").type(.sm).foregroundStyle(Tokens.text)
            }
            if app.sendsAfterCountdown {
              VStack(alignment: .leading, spacing: 8) {
                Text(app.sendCountdown == 1 ? "Countdown: 1 second" : "Countdown: \(app.sendCountdown) seconds")
                  .type(.sm).foregroundStyle(Tokens.text)
                HStack(spacing: 12) {
                  Slider(
                    value: Binding(
                      get: { Double(app.sendCountdown) },
                      set: { app.sendCountdown = Int($0.rounded()) }),
                    in: Double(Self.countdownRange.lowerBound)...Double(Self.countdownRange.upperBound),
                    step: 1
                  )
                  .tint(Color.palette(.rose, 500))
                  .accessibilityLabel("Countdown")
                  .accessibilityValue(app.sendCountdown == 1 ? "1 second" : "\(app.sendCountdown) seconds")
                  .sensoryFeedback(.selection, trigger: app.sendCountdown)
                  CountdownJunior(seconds: app.sendCountdown, range: Self.countdownRange)
                }
              }
            }
            VStack(alignment: .leading, spacing: 4) {
              Toggle(isOn: $app.locksAskJuniorDictation) {
                Text("Lock dictation in Ask Junior").type(.sm).foregroundStyle(Tokens.text)
              }
              Text(
                "Ask Junior keeps listening after each send, until you tap the mic. Double-tap the mic to lock dictation anywhere."
              )
              .type(.xs).foregroundStyle(Tokens.textMuted)
              .fixedSize(horizontal: false, vertical: true)
            }
          }
          card(
            "Live Activities",
            description:
              "Show a thread's work on the Lock Screen while it runs. Turn it on for one thread in Thread details, or for an automation on its page."
          ) {
            Toggle(
              isOn: Binding(
                get: { liveActivitySettings?.pinnedThreads ?? false },
                set: { pinned in Task { await saveLiveActivitySettings(["pinnedThreads": .bool(pinned)]) } })
            ) {
              Text("Show pinned threads").type(.sm).foregroundStyle(Tokens.text)
            }
            .disabled(liveActivitySettings == nil)
            HStack {
              Text("Show as stale with no update for").type(.sm).foregroundStyle(Tokens.text)
              Spacer()
              Picker(
                "Show as stale with no update for",
                selection: Binding(
                  get: { liveActivitySettings?.staleMinutes ?? app.liveActivityStaleMinutes },
                  set: { minutes in
                    Task { await saveLiveActivitySettings(["staleMinutes": .number(Double(minutes))]) }
                  })
              ) {
                ForEach(staleMinuteChoices, id: \.self) { minutes in
                  Text(Self.minutesLabel(minutes)).tag(minutes)
                }
              }
              .labelsHidden()
            }
            .disabled(liveActivitySettings == nil)
            if let liveActivityError {
              Text(liveActivityError).type(.xs).foregroundStyle(Tokens.textMuted)
            }
          }
          .task { liveActivitySettings = try? await app.liveActivitySettings() }
          card(
            "Done threads",
            description: "Archive your completed threads now. Archive applies to everyone in them."
          ) {
            Button(archiving ? "Archiving…" : "Archive done now", action: archiveDone)
              .buttonStyle(.dashboard(.outline))
              .disabled(archiving)
            if let archiveResult {
              Text(archiveResult).type(.xs).foregroundStyle(Tokens.textMuted)
            }
          }
          card(
            "Connection",
            description: app.server.isDemo
              ? "The demo shows sample data on this device. Sign out to connect to your \(app.agentName)."
              : "Signed in to \(app.agentName)."
          ) {
            VStack(alignment: .leading, spacing: 4) {
              Text(app.server.isDemo ? "Demo" : app.server.baseURL.absoluteString)
                .type(.sm, .medium).foregroundStyle(Tokens.text)
              if let version = app.serverVersion {
                Text("junior version \(version.rawValue)").type(.xs).foregroundStyle(Tokens.textMuted)
              }
            }
            if let error = app.shellError { InlineError(text: error.localizedDescription) }
            Button("Sign out", action: app.signOut)
              .buttonStyle(.dashboard(.outline))
              .accessibilityIdentifier("sign-out")
          }
          card("Logs", description: "Copy this launch's logs for a bug report. Message text is left out.") {
            Button("Copy logs", action: copyLogs)
              .buttonStyle(.dashboard(.outline))
            if let logsResult {
              Text(logsResult).type(.xs).foregroundStyle(Tokens.textMuted)
            }
          }
          #if DEBUG
            card("Debug", description: "Change launch arguments while the app runs.") {
              Button("Debug menu") { debugMenu = true }
                .buttonStyle(.dashboard(.outline))
            }
          #endif
        }
        .padding(16)
        .readableWidth()
      }
    }
    .background(Tokens.bg)
    #if DEBUG
      .sheet(isPresented: $debugMenu) { DebugMenu() }
    #endif
  }

  private func archiveDone() {
    struct Archived: Decodable, Sendable { var threads: [JSONValue] }
    archiving = true
    archiveResult = nil
    Task {
      defer { archiving = false }
      do {
        let result = try await app.call(.archiveThreads, ["filter": "done"], as: Archived.self)
        let count = result.threads.count
        archiveResult = count == 1 ? "Archived 1 thread." : "Archived \(count) threads."
        app.didWrite()
      } catch {
        archiveResult = (error as? JuniorAPIError)?.localizedDescription ?? "Could not archive."
      }
    }
  }

  private func copyLogs() {
    do {
      let lines = try recentLogLines()
      let header = [
        "Junior iOS \(AppBuild.current.label)",
        "Server \(app.server.baseURL.absoluteString), junior \(app.serverVersion?.rawValue ?? "unknown")",
      ]
      UIPasteboard.general.string = (header + lines).joined(separator: "\n")
      logsResult = lines.count == 1 ? "Copied 1 line." : "Copied \(lines.count) lines."
    } catch {
      logsResult = "Could not read the logs. \(error.localizedDescription)"
    }
  }

  /// The choices of Junior's dashboard, and the saved value if it is not one.
  private var staleMinuteChoices: [Int] {
    Array(Set([15, 30, 60, 120, 240, 480] + [liveActivitySettings?.staleMinutes].compactMap { $0 })).sorted()
  }

  private static func minutesLabel(_ minutes: Int) -> String {
    if minutes < 60 { return "\(minutes) minutes" }
    let hours = minutes / 60
    return hours == 1 ? "1 hour" : "\(hours) hours"
  }

  private func saveLiveActivitySettings(_ changes: [String: JSONValue]) async {
    do {
      liveActivitySettings = try await app.saveLiveActivitySettings(changes)
      liveActivityError = nil
    } catch {
      liveActivityError = "Could not save. Try again."
    }
  }

  /// A raised card: `text-lg font-bold` title, `text-sm` description.
  private func card<Content: View>(
    _ title: String, description: String? = nil, @ViewBuilder content: () -> Content
  ) -> some View {
    VStack(alignment: .leading, spacing: 16) {
      VStack(alignment: .leading, spacing: 4) {
        Text(title).type(.lg, .bold).foregroundStyle(Tokens.text).accessibilityAddTraits(.isHeader)
        if let description {
          Text(description).type(.sm).foregroundStyle(Tokens.textMuted)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      content()
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(20)
    .panelCard(radius: 10)
  }
}
