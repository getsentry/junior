import Foundation

/// A question that the agent asked (`mcpQuestionSchema`), with its answer.
public struct MessageQuestion: Decodable, Sendable, Hashable {
  public struct Status: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let open = Self(rawValue: "open")
    public static let answered = Self(rawValue: "answered")
    public static let dismissed = Self(rawValue: "dismissed")
  }

  public struct Option: Decodable, Sendable, Hashable {
    public var label: String
    public var description: String?
    public var recommended: Bool?
  }

  public struct Field: Decodable, Sendable, Hashable {
    public var id: QuestionFieldID
    public var label: String
    public var question: String?
    /// The choices. Absent for a typed answer.
    public var options: [Option]?
    /// An answer can pick more than one choice.
    public var multiple: Bool?
    /// The picked choices, or the typed answer.
    public var answers: [String]?
  }

  public var itemId: InboxItemID
  public var title: String
  /// Text above the fields, such as context for all of them.
  public var text: String?
  public var fields: [Field]
  /// The answer's "Additional notes".
  public var note: String?
  public var status: Status
  public var answeredBy: String?
}

/// A message in which its author answered, dismissed, or took a question
/// (`mcpMessageSchema.questionChange`).
public struct QuestionChange: Decodable, Sendable, Hashable {
  public struct Kind: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let answered = Self(rawValue: "answered")
    public static let dismissed = Self(rawValue: "dismissed")
    public static let taken = Self(rawValue: "taken")
  }

  public var kind: Kind
  public var question: MessageQuestion
}

/// The agent that sent a message (`mcpMessageSchema.from`).
public struct MessageSender: Decodable, Sendable, Hashable {
  public struct SendingThread: Decodable, Sendable, Hashable {
    public var threadId: ThreadID
    public var title: String
  }

  /// The message without its wrapper.
  public var text: String
  /// The person who the sending agent works for.
  public var author: String?
  /// Absent when the viewer cannot read the sending Thread.
  public var thread: SendingThread?
}
