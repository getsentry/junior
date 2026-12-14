import JuniorKit
import SwiftUI

extension EnvironmentValues {
  /// The linked work of the Conversation that the transcript shows, so its
  /// messages show each object's saved title and state.
  @Entry public var knownObjects = KnownObjects()
}

/// One object in a message (`ObjectRow.tsx`): its icon, its title over its
/// reference, and its state. The row opens the object.
public struct ObjectRow: View {
  @Environment(\.openURL) private var openURL
  public let work: LinkedWork

  public init(_ work: LinkedWork) {
    self.work = work
  }

  public var body: some View {
    Button {
      if let url = URL(string: work.url) { openURL(url) }
    } label: {
      HStack(spacing: 10) {
        PathIcon.octicon(work.iconName, size: 16).foregroundStyle(Tokens.textMuted)
        VStack(alignment: .leading, spacing: 2) {
          Text(work.title ?? work.label).type(.sm, .medium).foregroundStyle(Tokens.text)
          // A title of its own names the object, so the label is the
          // reference. Else the label is the title, and the type says what it is.
          Text(work.title != nil ? work.label : work.typeLabel).type(.xs).foregroundStyle(Tokens.textFaint)
        }
        .lineLimit(1)
        .truncationMode(.tail)
        Spacer(minLength: 0)
        if let status = work.statusLabel {
          Text(status)
            .type(.xxs, .medium)
            .foregroundStyle(Tokens.textMuted)
            .padding(.horizontal, 6)
            .frame(minHeight: 20)
            .overlay(Capsule().strokeBorder(Tokens.border))
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .frame(maxWidth: 600, alignment: .leading)
      .background(Tokens.surfacePanel, in: RoundedRectangle(cornerRadius: 8))
      .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Tokens.borderSubtle))
      .contentShape(RoundedRectangle(cornerRadius: 8))
    }
    .buttonStyle(.plain)
    .accessibilityLabel(
      [work.typeLabel, work.title ?? work.label, work.statusLabel].compactMap { $0 }.joined(separator: ", ")
    )
    .accessibilityAddTraits(.isLink)
  }
}
