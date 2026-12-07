import Foundation

/// One open Inbox item (`mcpInboxItemSchema`). Answers happen on the web.
public struct InboxItem: Decodable, Sendable, Hashable, Identifiable {
  /// Sent only when the subject has a web link. `id` can be an opaque
  /// provider id, such as GitHub's numeric pull request id, and `title` is
  /// unset when the provider can't be read.
  public struct Subject: Decodable, Sendable, Hashable {
    public var id: String
    public var title: String?
    public var url: String?

    /// The chip text: the title, else the link, never a bare opaque id.
    public var label: String { title ?? url ?? id }
  }

  public var id: String
  /// `notice` or `action`.
  public var kind: String
  /// `open`, `done`, or `dismissed`.
  public var status: String
  public var title: String
  public var body: String
  public var question: String?
  /// Names or emails. Empty when anyone can act.
  public var assignees: [String]
  public var canAct: Bool
  public var conversationIds: [String]
  public var subject: Subject?
  public var createdAt: Timestamp
  public var updatedAt: Timestamp
  public var url: String?

  /// The dashboard's `needsViewer` rule (`itemNeedsUser`): an open `action`
  /// item assigned to the viewer. Notices, such as a reply notice, and items
  /// for Everyone do not count. MCP sends no `assignees` for Everyone and for
  /// no one, so a listed assignee and `canAct` mean the viewer is one.
  public var needsViewer: Bool { status == "open" && kind == "action" && canAct && !assignees.isEmpty }
}
