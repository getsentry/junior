import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// Whether replies push, and "Working hours": when push notifications arrive,
/// on all of the person's devices.
struct NotificationScheduleForm: View {
  @Environment(AppModel.self) private var app
  let settings: NotificationSettings
  @Binding var schedule: NotificationSchedule
  let saving: Bool
  let save: () -> Void
  @State private var pickingTimezone = false

  /// Sunday is 0, and the week starts on Monday, as in the dashboard.
  private static let weekdays = [
    (day: 1, name: "Monday"), (day: 2, name: "Tuesday"), (day: 3, name: "Wednesday"), (day: 4, name: "Thursday"),
    (day: 5, name: "Friday"), (day: 6, name: "Saturday"), (day: 0, name: "Sunday"),
  ]

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      Toggle(isOn: $schedule.pushesReplies) {
        label("Also notify me when \(app.agentName) replies to a thread I started")
      }
      Text("Working hours").type(.base, .bold).foregroundStyle(Tokens.text).accessibilityAddTraits(.isHeader)
      VStack(alignment: .leading, spacing: 4) {
        Toggle(isOn: $schedule.followsSlack) { label("Follow my Slack notification schedule") }
        if schedule.followsSlack {
          note(
            settings.slackPausedNow == nil
              ? "\(app.agentName) cannot read your Slack notification schedule, so it uses the hours below."
              : "\(app.agentName) pauses notifications when Slack does. It uses the hours below only when it cannot read Slack."
          )
        }
      }
      Toggle(isOn: $schedule.workingHoursOnly) { label("Only notify me during working hours") }
      Group {
        HStack(spacing: 6) {
          ForEach(Self.weekdays, id: \.day) { weekday in dayButton(weekday.day, weekday.name) }
        }
        DatePicker(selection: time(\.start), displayedComponents: .hourAndMinute) { label("Start") }
        DatePicker(selection: time(\.end), displayedComponents: .hourAndMinute) { label("End") }
      }
      // `NotificationSchedule.date(ofClock:)` gives times in GMT.
      .environment(\.timeZone, .gmt)
      .disabled(!schedule.workingHoursOnly)
      .opacity(schedule.workingHoursOnly ? 1 : 0.6)
      VStack(alignment: .leading, spacing: 8) {
        label("Timezone")
        Button(timezoneLabel) { pickingTimezone = true }
          .buttonStyle(.dashboard(.outline))
          .accessibilityLabel("Timezone, \(timezoneLabel)")
      }
      note(
        settings.notifies(at: app.clock.now, with: schedule)
          ? "Notifications are on right now."
          : "Notifications are paused right now. Items still show in the Inbox.")
      Button(saving ? "Saving…" : "Save", action: save)
        .buttonStyle(.dashboard(.outline))
        .disabled(saving || !schedule.isValid || schedule == settings.schedule)
    }
    .sheet(isPresented: $pickingTimezone) {
      TimezonePicker(automatic: automaticLabel, timezone: $schedule.timezone)
    }
  }

  private var automaticLabel: String {
    settings.automaticTimezone.map { "Automatic: \($0)" } ?? "Automatic"
  }

  /// Without the source of the timezone, which does not fit on a narrow
  /// display. The picker shows it.
  private var timezoneLabel: String {
    schedule.timezone ?? (settings.automaticTimezone == nil ? "Automatic" : "Automatic: \(settings.timezone)")
  }

  private func label(_ text: String) -> some View {
    Text(text).type(.sm).foregroundStyle(Tokens.text)
  }

  private func note(_ text: String) -> some View {
    Text(text).type(.xs).foregroundStyle(Tokens.textMuted)
      .fixedSize(horizontal: false, vertical: true)
  }

  private func dayButton(_ day: Int, _ name: String) -> some View {
    let selected = schedule.days.contains(day)
    return Button {
      schedule.days = selected ? schedule.days.filter { $0 != day } : (schedule.days + [day]).sorted()
    } label: {
      Text(name.prefix(3)).type(.xs, .medium)
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        .foregroundStyle(selected ? Tokens.accentText : Tokens.textMuted)
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(selected ? Tokens.accent.opacity(0.1) : Tokens.surfaceRaised, in: RoundedRectangle(cornerRadius: 6))
        .overlay(
          RoundedRectangle(cornerRadius: 6)
            .strokeBorder(selected ? Tokens.accent.opacity(0.6) : Tokens.borderEmphasis))
    }
    .buttonStyle(.plain)
    .accessibilityLabel(name)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private func time(_ clock: WritableKeyPath<NotificationSchedule, String>) -> Binding<Date> {
    Binding(
      get: { NotificationSchedule.date(ofClock: schedule[keyPath: clock]) },
      set: { schedule[keyPath: clock] = NotificationSchedule.clock(of: $0) })
  }
}
