import Foundation

/// `getNotificationSettings`: when a person gets push notifications, and on
/// which devices. Junior keeps one schedule for all of a person's devices.
public struct NotificationSettings: Decodable, Sendable, Equatable {
  public var schedule: NotificationSchedule
  /// The timezone that the schedule uses now.
  public var timezone: String
  public var timezoneSource: String
  /// Whether Slack pauses notifications now, or nil when Junior cannot read
  /// the person's Slack schedule.
  public var slackPausedNow: Bool?
  public var devices: [PushDevice]

  /// Whether a push would arrive at `date` with `schedule`, which can be an
  /// unsaved change. Junior uses the hours only when it cannot follow Slack.
  public func notifies(at date: Date, with schedule: NotificationSchedule) -> Bool {
    if schedule.followsSlack, let slackPausedNow { return !slackPausedNow }
    return schedule.isOpen(at: date, in: TimeZone(identifier: schedule.timezone ?? timezone) ?? .current)
  }

  /// What "Automatic" resolves to, when no timezone is chosen.
  public var automaticTimezone: String? {
    let source: String
    switch timezoneSource {
    case "manual": return nil
    case "slack": source = "from Slack"
    case "saved": source = "from your profile"
    default: source = "app default"
    }
    return "\(timezone) (\(source))"
  }
}

public struct NotificationSchedule: Decodable, Sendable, Equatable {
  /// Junior follows Slack when this is missing.
  public var followSlack: Bool?
  /// Replies push when this is missing.
  public var pushReplies: Bool?
  public var workingHoursOnly: Bool
  /// Sunday is 0.
  public var days: [Int]
  /// 24-hour times, such as "09:00". An end before the start is on the next
  /// day.
  public var start: String
  public var end: String
  /// Nil picks the timezone automatically.
  public var timezone: String?

  public var followsSlack: Bool {
    get { followSlack != false }
    set { followSlack = newValue }
  }

  public var pushesReplies: Bool {
    get { pushReplies != false }
    set { pushReplies = newValue }
  }

  /// Junior refuses equal times, and hours with no day never notify.
  public var isValid: Bool { start != end && (!workingHoursOnly || !days.isEmpty) }

  /// Mirrors `isWithinNotificationSchedule`.
  func isOpen(at date: Date, in timeZone: TimeZone) -> Bool {
    guard workingHoursOnly else { return true }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = timeZone
    let parts = calendar.dateComponents([.weekday, .hour, .minute], from: date)
    let weekday = (parts.weekday ?? 1) - 1
    let time = Self.clockText(minutes: (parts.hour ?? 0) * 60 + (parts.minute ?? 0))
    if start < end { return days.contains(weekday) && time >= start && time < end }
    if time >= start { return days.contains(weekday) }
    return time < end && days.contains((weekday + 6) % 7)
  }

  /// The body of `saveNotificationSchedule`.
  public var arguments: [String: JSONValue] {
    var arguments: [String: JSONValue] = [
      "followSlack": .bool(followsSlack), "pushReplies": .bool(pushesReplies),
      "workingHoursOnly": .bool(workingHoursOnly),
      "days": .array(days.map { .number(Double($0)) }), "start": .string(start), "end": .string(end),
    ]
    arguments["timezone"] = timezone.map(JSONValue.string)
    return arguments
  }

  /// A 24-hour time as a date in GMT, for a time picker in GMT.
  public static func date(ofClock text: String) -> Date {
    let parts = text.split(separator: ":").compactMap { Int($0) }
    let minutes = parts.count == 2 ? parts[0] * 60 + parts[1] : 0
    return Date(timeIntervalSinceReferenceDate: TimeInterval(minutes * 60))
  }

  /// The 24-hour time that a time picker in GMT chose.
  public static func clock(of date: Date) -> String {
    let minutes = Int((date.timeIntervalSinceReferenceDate / 60).rounded(.down)) % 1440
    return clockText(minutes: (minutes + 1440) % 1440)
  }

  private static func clockText(minutes: Int) -> String {
    String(format: "%02d:%02d", minutes / 60, minutes % 60)
  }
}

/// A browser or an iOS device that gets the person's push notifications.
public struct PushDevice: Decodable, Sendable, Equatable, Identifiable {
  public var id: PushDeviceID
  public var kind: String
  public var addedAt: Timestamp
  /// A browser's push endpoint.
  public var endpoint: String?
  /// An iOS device's APNs token. An older Junior does not send it.
  public var token: String?
  public var name: String?

  public var displayName: String {
    if kind == "apns" { return name ?? "iOS app" }
    let host = endpoint.flatMap { URL(string: $0)?.host() } ?? ""
    let browser = Self.browsers.first { host == $0.pushHost || host.hasSuffix(".\($0.pushHost)") }
    return browser?.name ?? "Browser"
  }

  private static let browsers = [
    (pushHost: "push.services.mozilla.com", name: "Firefox"), (pushHost: "push.apple.com", name: "Safari"),
    (pushHost: "notify.windows.com", name: "Edge"), (pushHost: "fcm.googleapis.com", name: "Chrome"),
  ]
}
