import Foundation

/// One Automation (`mcpAutomationSchema`, or a REST list row or summary).
/// Changes happen on the web.
public struct Automation: Decodable, Sendable, Hashable, Identifiable {
  public struct Kind: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let scheduled = Self(rawValue: "scheduled")
    public static let event = Self(rawValue: "event")
  }

  public struct Status: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let active = Self(rawValue: "active")
    public static let blocked = Self(rawValue: "blocked")
    public static let paused = Self(rawValue: "paused")
    public static let completed = Self(rawValue: "completed")
  }

  public var id: AutomationID
  public var kind: Kind
  public var title: String
  public var task: AutomationTask
  public var status: Status
  public var statusReason: String?
  /// The schedule, or the events and filters that start a run.
  public var trigger: String
  public var nextRunAt: NextRunAt?
  /// Slack channel that gets the results.
  public var destination: String
  public var createdBy: CreatorLabel
  public var ownedByYou: Bool
  public var lastRunAt: LastRunAt?
  public var lastRunStatus: AutomationRun.Status?
  public var lastThreadId: ThreadID?
  public var url: String?

  private enum CodingKeys: String, CodingKey {
    case id, kind, title, task, status, statusReason, trigger, schedule, timezone, resource, nextRunAt
    case destination, createdBy, ownedByYou, ownedByViewer, lastRunAt, lastRunStatus, lastThreadId, url
  }

  /// The events and filters of a REST event Automation.
  private struct EventTrigger: Decodable {
    var events: [String]
    var filters: [String]
    var exclude: [String]
  }

  private struct Destination: Decodable { var label: String }

  /// Reads an MCP Automation, or a REST one, which keeps its schedule,
  /// trigger, and destination in their full form. The text matches the MCP
  /// view.
  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(AutomationID.self, forKey: .id)
    kind = try container.decode(Kind.self, forKey: .kind)
    title = try container.decode(String.self, forKey: .title)
    task = try container.decode(AutomationTask.self, forKey: .task)
    status = try container.decode(Status.self, forKey: .status)
    statusReason = try container.decodeIfPresent(String.self, forKey: .statusReason)
    if let text = try? container.decode(String.self, forKey: .trigger) {
      trigger = text
    } else if let event = try container.decodeIfPresent(EventTrigger.self, forKey: .trigger) {
      let resource = try container.decode(String.self, forKey: .resource)
      let on = "\(event.events.joined(separator: ", ")) on \(resource)"
      let skips = event.exclude.map { "skip when \($0)" }
      trigger = ([on] + event.filters + skips).joined(separator: "; ")
    } else {
      let schedule = try container.decode(String.self, forKey: .schedule)
      let timezone = try container.decode(String.self, forKey: .timezone)
      trigger = "\(schedule) (\(timezone))"
    }
    nextRunAt = try container.decodeIfPresent(NextRunAt.self, forKey: .nextRunAt)
    if let label = try? container.decode(String.self, forKey: .destination) {
      destination = label
    } else {
      destination = try container.decode(Destination.self, forKey: .destination).label
    }
    createdBy = try container.decode(CreatorLabel.self, forKey: .createdBy)
    ownedByYou =
      try container.decodeIfPresent(Bool.self, forKey: .ownedByYou)
      ?? container.decode(Bool.self, forKey: .ownedByViewer)
    lastRunAt = try container.decodeIfPresent(LastRunAt.self, forKey: .lastRunAt)
    lastRunStatus = try container.decodeIfPresent(AutomationRun.Status.self, forKey: .lastRunStatus)
    lastThreadId = try container.decodeIfPresent(ThreadID.self, forKey: .lastThreadId)
    url =
      try container.decodeIfPresent(String.self, forKey: .url)
      ?? dashboardLink(decoder, "/automations/\(formEncode(id.rawValue))")
  }
}
