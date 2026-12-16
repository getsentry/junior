import Foundation

/// One Conversation (`mcpConversationSchema`).
public struct MCPConversation: Decodable, Sendable, Hashable, Identifiable {
  public var conversationId: String
  public var title: String
  /// What was asked and what happened, as of the last Turn.
  public var summary: String?
  public var status: ConversationStatus
  /// A Turn runs or waits to start. `status` can read `needs_input` meanwhile,
  /// so live views poll and show work on this, not on `status`.
  public var turnActive: Bool
  /// The roll-up over this Conversation and its child agents. Lists show
  /// this, not `status`.
  public var treeState: ConversationStatus
  /// `slack`, `api` (the dashboard or MCP), `scheduler`, or `internal`.
  public var surface: String
  public var channelName: String?
  public var locationUrl: String?
  public var startedAt: Timestamp
  /// Newest activity. Archive takes this exact value.
  public var lastSeenAt: Timestamp
  public var archivedAt: Timestamp?
  public var pinnedAt: Timestamp?
  public var url: String?

  public var id: String { conversationId }

  private enum CodingKeys: String, CodingKey {
    case conversationId, title, displayTitle, summary, status, turnActive, treeState, surface, channelName
    case channelNameRedacted, locationUrl, startedAt, lastSeenAt, archivedAt, pinnedAt, url
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    conversationId = try container.decode(String.self, forKey: .conversationId)
    // A REST feed row names its title `displayTitle`.
    title =
      try container.decodeIfPresent(String.self, forKey: .title)
      ?? container.decode(String.self, forKey: .displayTitle)
    summary = try container.decodeIfPresent(String.self, forKey: .summary)
    status = try container.decode(ConversationStatus.self, forKey: .status)
    // Junior 0.310 and older send no `turnActive`; their `active` status
    // covers a running Turn, so a phone stays usable against an older server.
    turnActive =
      try container.decodeIfPresent(Bool.self, forKey: .turnActive)
      ?? (status == .working || status.rawValue == "active")
    // Junior 0.310 and older send no `treeState` either, so their lists keep
    // the old reading of `status`.
    treeState =
      try container.decodeIfPresent(ConversationStatus.self, forKey: .treeState)
      ?? (status == .needsInput ? .needsInput : turnActive ? .working : .done)
    surface = try container.decode(String.self, forKey: .surface)
    // A REST feed row keeps a channel name that the viewer may not see, and
    // marks it redacted.
    let redacted = try container.decodeIfPresent(Bool.self, forKey: .channelNameRedacted) == true
    channelName = try redacted ? nil : container.decodeIfPresent(String.self, forKey: .channelName)
    locationUrl = try container.decodeIfPresent(String.self, forKey: .locationUrl)
    startedAt = try container.decode(Timestamp.self, forKey: .startedAt)
    lastSeenAt = try container.decode(Timestamp.self, forKey: .lastSeenAt)
    archivedAt = try container.decodeIfPresent(Timestamp.self, forKey: .archivedAt)
    pinnedAt = try container.decodeIfPresent(Timestamp.self, forKey: .pinnedAt)
    url = try container.decodeIfPresent(String.self, forKey: .url)
  }

  /// Where it lives, as the dashboard labels it.
  public var locationLabel: String? {
    switch surface {
    case "slack": channelName.map { "#\($0)" } ?? "Slack"
    case "scheduler": "Automation"
    default: nil
    }
  }
}
