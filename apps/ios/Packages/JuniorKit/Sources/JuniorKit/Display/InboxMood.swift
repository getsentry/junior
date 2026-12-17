import Foundation

/// How Junior feels about the Inbox items that wait on you, from calm to
/// frantic as they pile up. The widgets pick Junior's look and line from it.
public enum InboxMood: Sendable, Equatable, CaseIterable {
  case clear, steady, antsy, frantic

  public init(needsYou count: Int) {
    switch count {
    case ...0: self = .clear
    case 1...3: self = .steady
    case 4...9: self = .antsy
    default: self = .frantic
    }
  }

  /// The line under the count.
  public var line: String {
    switch self {
    case .clear: "All clear. Junior is chilling."
    case .steady: "Junior is keeping an eye on these."
    case .antsy: "Junior is getting antsy."
    case .frantic: "Junior is spiraling."
    }
  }

  /// The short label for the Lock Screen and the inline widget.
  public static func needsYou(_ count: Int) -> String {
    count <= 0 ? "Inbox clear" : "\(count) need\(count == 1 ? "s" : "") you"
  }
}
