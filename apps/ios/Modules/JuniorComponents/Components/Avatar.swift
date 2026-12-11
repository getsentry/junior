import JuniorKit
import JuniorState
import SwiftUI

/// Person avatar: the profile photo, or a violet-300 circle with initials
/// until it loads or when it fails; Junior shows its avatar.
public struct Avatar: View {
  public enum Kind {
    /// A person, by display name and the path of their profile photo.
    case person(String?, photo: String?)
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
    case .person(let name, let photo):
      Circle().fill(Color.palette(.violet, 300)).frame(width: size, height: size)
        .overlay(
          Text(Self.initials(name))
            .type(.xs, .semibold)
            .foregroundStyle(Tokens.textInverse)
            .minimumScaleFactor(0.5)
            .padding(2)
        )
        .overlay { if let photo { Photo(path: photo) } }
        .accessibilityHidden(true)
    }
  }

  /// A profile photo, which loads with the sign-in token.
  private struct Photo: View {
    @Environment(AppModel.self) private var app
    let path: String
    @State private var image: UIImage?

    // `Color.clear`, not an empty view, so `task` runs before the photo loads.
    var body: some View {
      Color.clear
        .overlay { if let image { Image(uiImage: image).resizable().scaledToFill() } }
        .clipShape(Circle())
        .task(id: path) { image = await app.photo(path) }
    }
  }

  /// Up to two initials, as the dashboard avatar shows them.
  static func initials(_ name: String?) -> String {
    let words = (name ?? "").split(whereSeparator: { " ._-@".contains($0) })
    let letters = words.prefix(2).compactMap { $0.first.map { String($0).uppercased() } }
    return letters.isEmpty ? "?" : letters.joined()
  }
}
