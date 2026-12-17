import Foundation

/// One piece of outside work that a Thread links to
/// (`mcpLinkedWorkSchema`), such as a pull request.
public struct LinkedWork: Decodable, Sendable, Hashable, Identifiable {
  /// A type from a newer Junior decodes as it is.
  public struct ObjectType: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let codeChange = Self(rawValue: "code_change")
    public static let task = Self(rawValue: "task")
    public static let automation = Self(rawValue: "automation")
    public static let deployment = Self(rawValue: "deployment")
    public static let calendarEvent = Self(rawValue: "calendar_event")
    public static let conversation = Self(rawValue: "conversation")
    public static let person = Self(rawValue: "person")
    public static let document = Self(rawValue: "document")
    public static let message = Self(rawValue: "message")
    public static let webPage = Self(rawValue: "web_page")
    public static let chart = Self(rawValue: "chart")
    public static let event = Self(rawValue: "event")
    public static let trace = Self(rawValue: "trace")
    public static let release = Self(rawValue: "release")
    public static let dashboard = Self(rawValue: "dashboard")
    public static let monitor = Self(rawValue: "monitor")
    public static let alert = Self(rawValue: "alert")
  }

  /// With `key`, names the entry in a message's `cards`.
  public var plugin: PluginName
  public var key: LinkedWorkKey
  public var objectType: ObjectType
  /// Short reference, such as `getsentry/junior#35`.
  public var label: String
  public var title: String?
  /// Provider state, such as `open` or `merged`.
  public var status: LinkedWorkStatus?
  public var url: String

  public var id: String { "\(plugin.rawValue):\(key.rawValue)" }
}
