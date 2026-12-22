import Foundation
import Testing

@testable import JuniorKit

@Suite struct NotificationSettingsTests {
  private func settings(slackPausedNow: Bool? = nil) throws -> NotificationSettings {
    let paused = slackPausedNow.map { "\"slackPausedNow\": \($0)," } ?? ""
    let json = """
      {
        "publicKey": "key", "timezone": "America/Anchorage", "timezoneSource": "slack", \(paused)
        "schedule": { "workingHoursOnly": true, "days": [1, 2, 3, 4, 5], "start": "09:00", "end": "18:00" },
        "devices": [
          { "id": "1", "kind": "web", "addedAt": "2026-12-22T12:00:00.000Z",
            "endpoint": "https://fcm.googleapis.com/fcm/send/a" },
          { "id": "2", "kind": "web", "addedAt": "2026-12-22T12:00:00.000Z", "endpoint": "https://example.com/a" },
          { "id": "3", "kind": "apns", "addedAt": "2026-12-22T12:00:00.000Z", "name": "iPhone", "token": "ab" },
          { "id": "4", "kind": "apns", "addedAt": "2026-12-22T12:00:00.000Z" }
        ]
      }
      """
    return try JSONDecoder().decode(NotificationSettings.self, from: Data(json.utf8))
  }

  private func date(_ text: String) throws -> Date { try #require(Date.junior(text)) }

  @Test func namesDevicesAsTheDashboardDoes() throws {
    #expect(try settings().devices.map(\.displayName) == ["Chrome", "Browser", "iPhone", "iOS app"])
  }

  @Test func notifiesOnlyInWorkingHours() throws {
    let settings = try settings()
    // Tuesday, 9:00 and 18:00 in Anchorage.
    #expect(settings.notifies(at: try date("2026-12-22T18:00:00.000Z"), with: settings.schedule))
    #expect(!settings.notifies(at: try date("2026-12-23T03:00:00.000Z"), with: settings.schedule))
    // Saturday noon.
    #expect(!settings.notifies(at: try date("2026-12-26T21:00:00.000Z"), with: settings.schedule))
    var tokyo = settings.schedule
    tokyo.timezone = "Asia/Tokyo"
    #expect(!settings.notifies(at: try date("2026-12-22T18:00:00.000Z"), with: tokyo))
  }

  @Test func hoursPastMidnightBelongToTheDayTheyStart() throws {
    let settings = try settings()
    var night = settings.schedule
    night.timezone = "GMT"
    night.days = [5]
    night.start = "22:00"
    night.end = "06:00"
    #expect(settings.notifies(at: try date("2026-12-25T23:00:00.000Z"), with: night))
    #expect(settings.notifies(at: try date("2026-12-26T05:59:00.000Z"), with: night))
    #expect(!settings.notifies(at: try date("2026-12-26T06:00:00.000Z"), with: night))
    #expect(!settings.notifies(at: try date("2026-12-25T05:00:00.000Z"), with: night))
  }

  @Test func followsSlackBeforeTheHours() throws {
    let noon = try date("2026-12-22T21:00:00.000Z")
    let settings = try settings(slackPausedNow: true)
    #expect(!settings.notifies(at: noon, with: settings.schedule))
    var hours = settings.schedule
    hours.followsSlack = false
    #expect(settings.notifies(at: noon, with: hours))
  }

  @Test func refusesHoursThatNeverNotify() throws {
    var schedule = try settings().schedule
    schedule.days = []
    #expect(!schedule.isValid)
    schedule.workingHoursOnly = false
    #expect(schedule.isValid)
    schedule.end = schedule.start
    #expect(!schedule.isValid)
  }

  @Test func timesSurviveATimePicker() {
    for clock in ["00:00", "09:05", "23:59"] {
      #expect(NotificationSchedule.clock(of: NotificationSchedule.date(ofClock: clock)) == clock)
    }
    #expect(NotificationSchedule.clock(of: Date(timeIntervalSinceReferenceDate: -60)) == "23:59")
  }
}
