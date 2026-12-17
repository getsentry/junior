import Foundation

/// One open Inbox item (`mcpInboxItemSchema`). Answers happen on the web.
public struct InboxItem: Decodable, Sendable, Hashable, Identifiable {
  /// Sent only when the subject has a web link. `id` can be an opaque
  /// provider id, such as GitHub's numeric pull request id, and `title` is
  /// unset when the provider can't be read.
  public struct Subject: Decodable, Sendable, Hashable {
    public var id: InboxSubjectID
    public var title: String?
    public var url: String?

    /// The chip text: the title, else the link, never a bare opaque id.
    public var label: String { title ?? url ?? id.rawValue }
  }

  public struct Kind: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let notice = Self(rawValue: "notice")
    public static let action = Self(rawValue: "action")
  }

  public struct Status: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let open = Self(rawValue: "open")
    public static let done = Self(rawValue: "done")
    public static let dismissed = Self(rawValue: "dismissed")
  }

  public var id: InboxItemID
  public var kind: Kind
  public var status: Status
  public var title: String
  public var body: String
  public var question: String?
  /// Names or emails. Empty when anyone can act.
  public var assignees: [String]
  public var canAct: Bool
  /// It waits on you: an open `action` item assigned to you that you did not
  /// snooze. The Inbox badge and "Needs you" count these, as the dashboard
  /// does.
  public var needsViewer: Bool
  public var threadIds: [ThreadID]
  public var subject: Subject?
  public var createdAt: CreatedAt
  public var updatedAt: UpdatedAt
  public var url: String?

  private enum CodingKeys: String, CodingKey {
    case id, kind, status, title, body, question, assignees, assignedToEveryone, canAct, needsViewer
    case threadIds, subject, createdAt, updatedAt, url, request
  }

  /// A person that a REST item names.
  private struct Person: Decodable {
    var displayName: String?
    var email: String
  }

  /// The question of a REST item: its text, else its fields.
  private struct Request: Decodable {
    struct Field: Decodable {
      var label: String
      var description: String?
    }
    var question: String?
    var fields: [Field]?
  }

  /// A REST subject keeps its title on its card.
  private struct WireSubject: Decodable {
    struct Card: Decodable { var title: String? }
    var id: InboxSubjectID
    var title: String?
    var url: String?
    var object: Card?
  }

  /// Reads an MCP item, or a REST item, which names people and asks its
  /// question in their full form.
  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(InboxItemID.self, forKey: .id)
    kind = try container.decode(Kind.self, forKey: .kind)
    status = try container.decode(Status.self, forKey: .status)
    title = try container.decode(String.self, forKey: .title)
    body = try container.decode(String.self, forKey: .body)
    if let names = try? container.decode([String].self, forKey: .assignees) {
      assignees = names
    } else if try container.decodeIfPresent(Bool.self, forKey: .assignedToEveryone) == true {
      assignees = []
    } else {
      assignees = try container.decode([Person].self, forKey: .assignees).map { $0.displayName ?? $0.email }
    }
    if let text = try container.decodeIfPresent(String.self, forKey: .question) {
      question = text
    } else if let request = try container.decodeIfPresent(Request.self, forKey: .request), let fields = request.fields {
      question = request.question ?? fields.map { $0.description ?? $0.label }.joined(separator: "\n\n")
    } else {
      question = nil
    }
    canAct = try container.decode(Bool.self, forKey: .canAct)
    needsViewer = try container.decode(Bool.self, forKey: .needsViewer)
    threadIds = try container.decode([ThreadID].self, forKey: .threadIds)
    subject = try container.decodeIfPresent(WireSubject.self, forKey: .subject).flatMap { wire in
      wire.url.map { Subject(id: wire.id, title: wire.title ?? wire.object?.title, url: $0) }
    }
    createdAt = try container.decode(CreatedAt.self, forKey: .createdAt)
    updatedAt = try container.decode(UpdatedAt.self, forKey: .updatedAt)
    url =
      try container.decodeIfPresent(String.self, forKey: .url)
      ?? dashboardLink(decoder, "/inbox?item=\(formEncode(id.rawValue))")
  }
}
