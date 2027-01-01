import JuniorComponents
import JuniorKit
import SwiftUI

/// The Junior the app is signed in to, and the changelog beside it.
struct ServerFooter: View {
  let host: String
  let version: ServerVersion?
  let checked: String?
  let build: AppBuild
  let changelogBadge: Bool
  let openChangelog: () -> Void

  var body: some View {
    HStack(spacing: 8) {
      VStack(alignment: .leading, spacing: 2) {
        Text(host).type(.xs, .semibold).foregroundStyle(Tokens.text)
        if let version {
          Text("junior version \(version.rawValue)").type(.xs).foregroundStyle(Tokens.textMuted)
        }
        if let checked {
          Text("checked \(checked)").type(.xs).foregroundStyle(Tokens.textMuted)
        }
        Text("iOS app \(build.label)").type(.xs).foregroundStyle(Tokens.textMuted)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .combine)
      Button(action: openChangelog) {
        HStack(spacing: 6) {
          Text("Changelog")
          if changelogBadge { Dot(color: Color.palette(.red, 500), size: 8) }
        }
        .type(.xs, .medium)
        .foregroundStyle(Tokens.textMuted)
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .contentShape(Rectangle())
      }
      .buttonStyle(PressableStyle(radius: 6))
      .accessibilityLabel(changelogBadge ? "Changelog, new" : "Changelog")
      .accessibilityIdentifier("show-changelog")
    }
    .padding(.leading, 16)
    .padding(.trailing, 8)
    .padding(.vertical, 12)
    .hairline(.top, Tokens.borderSubtle)
  }
}
