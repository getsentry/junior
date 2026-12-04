import JuniorKit
import SwiftUI

/// Person avatar: violet-300 circle with initials; Junior shows its avatar.
public struct Avatar: View {
  public enum Kind {
    /// A person, by display name.
    case person(String?)
    case agent
    case parentAgent
    /// An Event or Automation that started a Turn.
    case event
  }

  public let kind: Kind
  public var size: CGFloat = 24

  public init(kind: Kind, size: CGFloat = 24) {
    self.kind = kind
    self.size = size
  }

  public var body: some View {
    switch kind {
    case .agent:
      Image("JuniorAvatar")
        .resizable()
        .interpolation(.high)
        .scaledToFit()
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    case .event:
      Circle().fill(Tokens.surfaceHover).frame(width: size, height: size)
        .overlay(Icon("zap", size: 14).foregroundStyle(Color.palette(.amber, 300)))
        .accessibilityHidden(true)
    case .parentAgent:
      Circle().fill(Tokens.surfaceHover).frame(width: size, height: size)
        .overlay(Icon("bot", size: 15).foregroundStyle(Color.palette(.cyan, 200)))
        .accessibilityHidden(true)
    case .person(let name):
      Circle().fill(Color.palette(.violet, 300)).frame(width: size, height: size)
        .overlay(
          Text(Self.initials(name))
            .type(.xs, .semibold)
            .foregroundStyle(Tokens.textInverse)
            .minimumScaleFactor(0.5)
            .padding(2)
        )
        .accessibilityHidden(true)
    }
  }

  /// Up to two initials, as the dashboard avatar shows them.
  static func initials(_ name: String?) -> String {
    let words = (name ?? "").split(whereSeparator: { " ._-@".contains($0) })
    let letters = words.prefix(2).compactMap { $0.first.map { String($0).uppercased() } }
    return letters.isEmpty ? "?" : letters.joined()
  }
}
