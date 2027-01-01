import Foundation

/// One Thread (`mcpThreadSchema`).
public struct MCPThread: Decodable, Sendable, Hashable, Identifiable {
  public struct Surface: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let slack = Self(rawValue: "slack")
    public static let api = Self(rawValue: "api")
    public static let scheduler = Self(rawValue: "scheduler")
    public static let `internal` = Self(rawValue: "internal")
  }

  public var threadId: ThreadID
  public var title: String
  /// What was asked and what happened, as of the last Turn.
  public var summary: String?
  public var status: ThreadStatus
  /// A Turn runs or waits to start. `status` can read `needs_input` meanwhile,
  /// so live views poll and show work on this, not on `status`.
  public var turnActive: Bool
  /// The roll-up over this Thread and its child agents. Lists show
  /// this, not `status`.
  public var treeState: ThreadStatus
  /// `api` is the dashboard or MCP.
  public var surface: Surface
  public var channelName: String?
  public var locationUrl: String?
  /// Whether its Slack replies are paused, or nil when the viewer cannot
  /// pause them.
  public var deliveryPaused: Bool?
  public var startedAt: StartedAt
  public var lastSeenAt: LastSeenAt
  public var archivedAt: ArchivedAt?
  public var pinnedAt: PinnedAt?
  public var url: String?

  public var id: ThreadID { threadId }

  private enum CodingKeys: String, CodingKey {
    case threadId, title, displayTitle, summary, status, turnActive, treeState, surface, channelName
    case channelNameRedacted, locationUrl, deliveryPaused, startedAt, lastSeenAt, archivedAt, pinnedAt, url
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    threadId = try container.decode(ThreadID.self, forKey: .threadId)
    // A REST feed row names its title `displayTitle`.
    title =
      try container.decodeIfPresent(String.self, forKey: .title)
      ?? container.decode(String.self, forKey: .displayTitle)
    summary = try container.decodeIfPresent(String.self, forKey: .summary)
    status = try container.decode(ThreadStatus.self, forKey: .status)
    // Junior 0.310 and older send no `turnActive`; their `active` status
    // covers a running Turn, so a phone stays usable against an older server.
    turnActive =
      try container.decodeIfPresent(Bool.self, forKey: .turnActive)
      ?? (status == .working || status.rawValue == "active")
    // Junior 0.310 and older send no `treeState` either, so their lists keep
    // the old reading of `status`.
    treeState =
      try container.decodeIfPresent(ThreadStatus.self, forKey: .treeState)
      ?? (status == .needsInput ? .needsInput : turnActive ? .working : .done)
    surface = try container.decode(Surface.self, forKey: .surface)
    // A REST feed row keeps a channel name that the viewer may not see, and
    // marks it redacted.
    let redacted = try container.decodeIfPresent(Bool.self, forKey: .channelNameRedacted) == true
    channelName = try redacted ? nil : container.decodeIfPresent(String.self, forKey: .channelName)
    locationUrl = try container.decodeIfPresent(String.self, forKey: .locationUrl)
    deliveryPaused = try container.decodeIfPresent(Bool.self, forKey: .deliveryPaused)
    startedAt = try container.decode(StartedAt.self, forKey: .startedAt)
    lastSeenAt = try container.decode(LastSeenAt.self, forKey: .lastSeenAt)
    archivedAt = try container.decodeIfPresent(ArchivedAt.self, forKey: .archivedAt)
    pinnedAt = try container.decodeIfPresent(PinnedAt.self, forKey: .pinnedAt)
    url = try container.decodeIfPresent(String.self, forKey: .url)
  }

  /// Where it lives, as the dashboard labels it.
  public var locationLabel: String? {
    switch surface {
    case .slack: channelName.map { "#\($0)" } ?? "Slack"
    case .scheduler: "Automation"
    default: nil
    }
  }
}
