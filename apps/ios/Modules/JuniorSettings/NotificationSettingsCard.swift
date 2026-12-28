import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI
import UIKit

/// Push notifications (`NotificationSettingsCard.tsx`): the devices that get
/// them, a test, and the working hours. iOS Settings turns them on or off for
/// this device, so the card links there when they are off.
struct NotificationSettingsCard: View {
  @Environment(AppModel.self) private var app
  @Environment(\.openURL) private var openURL
  @State private var settings: NotificationSettings?
  /// The hours as the person edits them, until they save.
  @State private var draft: NotificationSchedule?
  @State private var blocked = false
  @State private var busy = false
  @State private var testResult: String?
  @State private var error: String?

  var body: some View {
    SettingsCard("Push notifications", description: "Get a notification when \(app.agentName) needs you.") {
      if blocked {
        Text("Notifications are off for \(app.agentName) in iOS Settings.")
          .type(.sm).foregroundStyle(Tokens.text)
          .fixedSize(horizontal: false, vertical: true)
        Button("Open iOS Settings") {
          if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
        }
        .buttonStyle(.dashboard(.outline))
      }
      if let settings {
        if !blocked {
          Button("Send a test", action: sendTest)
            .buttonStyle(.dashboard(.outline))
            .disabled(busy)
          if let testResult {
            Text(testResult).type(.xs).foregroundStyle(Tokens.textMuted)
          }
        }
        if !settings.devices.isEmpty { devices(settings.devices) }
        if let draft = Binding($draft) {
          NotificationScheduleForm(settings: settings, schedule: draft, saving: busy, save: save)
        }
      }
      if let error { InlineError(text: error) }
    }
    .task { await loadSettings() }
    .task { await checkPermission() }
    .onChange(of: app.isActive) { _, active in
      guard active else { return }
      Task { await loadSettings() }
      Task { await checkPermission() }
    }
  }

  private func loadSettings() async {
    await update { try await app.notificationSettings() }
  }

  private func checkPermission() async {
    let wasBlocked = blocked
    blocked = await AppModel.notificationsBlocked()
    if wasBlocked, !blocked { await app.registerForNotifications() }
  }

  private func devices(_ devices: [PushDevice]) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("Devices").type(.base, .bold).foregroundStyle(Tokens.text).accessibilityAddTraits(.isHeader)
      ForEach(devices) { device in
        HStack {
          VStack(alignment: .leading, spacing: 2) {
            Text(device.displayName).type(.sm).foregroundStyle(Tokens.text)
            if let addedAt = device.addedAt.date {
              Text("Added \(app.clock.relative(addedAt))").type(.xs).foregroundStyle(Tokens.textMuted)
            }
          }
          Spacer()
          if app.isThisDevice(device) {
            Text("This device").type(.sm).foregroundStyle(Tokens.textMuted)
          } else {
            Button("Remove") { change { try await app.removePushDevice(device.id) } }
              .buttonStyle(.dashboard(.destructive))
              .disabled(busy)
              .accessibilityLabel("Remove \(device.displayName)")
          }
        }
        .frame(minHeight: 44)
      }
    }
  }

  private func save() {
    guard let draft else { return }
    change { try await app.saveNotificationSchedule(draft) }
  }

  private func sendTest() {
    busy = true
    testResult = nil
    Task {
      defer { busy = false }
      do {
        testResult = try await app.sendTestNotification() > 0 ? "Test sent." : "No device got the test."
        error = nil
      } catch {
        self.error = error.localizedDescription
      }
    }
  }

  private func change(_ request: @escaping @MainActor () async throws -> NotificationSettings) {
    busy = true
    Task {
      defer { busy = false }
      await update(request)
    }
  }

  /// Show the settings that Junior returns. Hours that the person is editing
  /// stay.
  private func update(_ request: @MainActor () async throws -> NotificationSettings) async {
    do {
      let next = try await request()
      if draft == nil || draft == settings?.schedule { draft = next.schedule }
      settings = next
      error = nil
    } catch {
      // The card went away while it loaded.
      if !Task.isCancelled { self.error = error.localizedDescription }
    }
  }
}
