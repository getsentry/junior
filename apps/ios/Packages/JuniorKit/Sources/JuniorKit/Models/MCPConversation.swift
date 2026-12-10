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
  /// One of its tree has an active Watch or a pending Timer. It is not work.
  public var watching: Bool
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
  /// Visible Threads under it, each with its own. Only `searchConversations`
  /// with `includeThreads` sets them; Tasks never show.
  public var threads: [MCPConversation]?
  /// Threads that the server's cap left out of a root's `threads`.
  public var omittedThreadCount: Int?

  public var id: String { conversationId }

  private enum CodingKeys: String, CodingKey {
    case conversationId, title, summary, status, turnActive, treeState, watching, surface, channelName, locationUrl
    case startedAt, lastSeenAt, archivedAt, pinnedAt, url, threads, omittedThreadCount
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    conversationId = try container.decode(String.self, forKey: .conversationId)
    title = try container.decode(String.self, forKey: .title)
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
    watching = try container.decodeIfPresent(Bool.self, forKey: .watching) ?? false
    surface = try container.decode(String.self, forKey: .surface)
    channelName = try container.decodeIfPresent(String.self, forKey: .channelName)
    locationUrl = try container.decodeIfPresent(String.self, forKey: .locationUrl)
    startedAt = try container.decode(Timestamp.self, forKey: .startedAt)
    lastSeenAt = try container.decode(Timestamp.self, forKey: .lastSeenAt)
    archivedAt = try container.decodeIfPresent(Timestamp.self, forKey: .archivedAt)
    pinnedAt = try container.decodeIfPresent(Timestamp.self, forKey: .pinnedAt)
    url = try container.decodeIfPresent(String.self, forKey: .url)
    threads = try container.decodeIfPresent([MCPConversation].self, forKey: .threads)
    omittedThreadCount = try container.decodeIfPresent(Int.self, forKey: .omittedThreadCount)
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
