import Foundation
import Testing

@testable import JuniorKit

@Suite struct AutomationGlanceTests {
  private func automation(
    _ id: AutomationID, status: Automation.Status = .active, lastRun: AutomationRun.Status? = nil,
    nextRun: String? = nil
  ) throws -> Automation {
    var automation = try #require(try fixture("searchAutomations", as: AutomationList.self).automations.first)
    automation.id = id
    automation.title = id.rawValue
    automation.status = status
    automation.lastRunStatus = lastRun
    automation.nextRunAt = nextRun.map { NextRunAt(rawValue: Timestamp(raw: $0)) }
    return automation
  }

  @Test func countsBlockedAndFailedAutomations() throws {
    let glance = AutomationGlance(
      [
        try automation("blocked", status: .blocked),
        try automation("failed", lastRun: .failed),
        try automation("paused after a failure", status: .paused, lastRun: .failed),
        try automation("fine", lastRun: .completed),
      ], now: Date())
    #expect(glance.total == 4)
    #expect(glance.needsLook == 2)
    #expect(glance.summary == "2 need a look")
  }

  @Test func listsTheSoonestActiveRuns() throws {
    let now = try #require(Date.junior("2026-08-10T12:00:00.000Z"))
    let glance = AutomationGlance(
      [
        try automation("later", nextRun: "2026-08-10T18:00:00.000Z"),
        try automation("past", nextRun: "2026-08-10T11:00:00.000Z"),
        try automation("paused", status: .paused, nextRun: "2026-08-10T13:00:00.000Z"),
        try automation("soon", nextRun: "2026-08-10T12:30:00.000Z"),
        try automation("event"),
      ], now: now, upcomingLimit: 2)
    #expect(glance.upcoming.map(\.id) == ["soon", "later"])
    #expect(glance.summary == "All Automations healthy")
    #expect(AutomationGlance([], now: now).summary == "No Automations yet")
  }
}
