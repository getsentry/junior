import Foundation

/// What the Automations widgets show of your Automations: how many need a
/// look, because they are blocked or their last run failed, and the next
/// scheduled runs.
public struct AutomationGlance: Sendable, Equatable {
  public struct Upcoming: Sendable, Equatable, Identifiable {
    public var id: AutomationID
    public var title: String
    public var at: Date

    public init(id: AutomationID, title: String, at: Date) {
      self.id = id
      self.title = title
      self.at = at
    }
  }

  public var total: Int
  public var needsLook: Int
  /// The soonest runs first.
  public var upcoming: [Upcoming]

  public init(total: Int, needsLook: Int, upcoming: [Upcoming]) {
    self.total = total
    self.needsLook = needsLook
    self.upcoming = upcoming
  }

  public init(_ automations: [Automation], now: Date, upcomingLimit: Int = 3) {
    total = automations.count
    needsLook = automations.filter(\.needsLook).count
    upcoming = automations
      .compactMap { automation -> Upcoming? in
        guard automation.status == .active, let at = automation.nextRunAt?.rawValue.date, at > now else { return nil }
        return Upcoming(id: automation.id, title: automation.title, at: at)
      }
      .sorted { $0.at < $1.at }
      .prefix(upcomingLimit)
      .map { $0 }
  }

  /// The short label for the Lock Screen and the line under the count.
  public var summary: String {
    switch (total, needsLook) {
    case (0, _): "No Automations yet"
    case (_, 0): "All Automations healthy"
    case (_, 1): "1 needs a look"
    default: "\(needsLook) need a look"
    }
  }
}

extension Automation {
  /// Blocked, or active after a failed run. A paused or completed
  /// Automation waits on nobody.
  var needsLook: Bool {
    status == .blocked || (status == .active && lastRunStatus == .failed)
  }
}
