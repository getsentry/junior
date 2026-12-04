import JuniorKit
import SwiftUI

/// Shiki `github-dark` / `github-light` token colors.
enum CodeColors {
  static func color(_ kind: CodeTokenKind) -> Color {
    switch kind {
    case .plain: Tokens.dynamic(dark: 0xE1E4E8, light: 0x24292E)
    case .keyword: Tokens.dynamic(dark: 0xF97583, light: 0xD73A49)
    case .string: Tokens.dynamic(dark: 0x9ECBFF, light: 0x032F62)
    case .number, .property: Tokens.dynamic(dark: 0x79B8FF, light: 0x005CC5)
    case .comment: Tokens.dynamic(dark: 0x6A737D, light: 0x6A737D)
    case .function, .type: Tokens.dynamic(dark: 0xB392F0, light: 0x6F42C1)
    }
  }
}
