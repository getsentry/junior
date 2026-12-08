import JuniorKit
import SwiftUI

/// Message body Markdown (`display-text/markdown.tsx`): 16pt Inter with a
/// 1.625 line height, 12pt between blocks.
public struct MarkdownView: View {
  public let blocks: [MarkdownBlock]
  public var step: TextStep = .base
  public var color: Color = Tokens.text
  /// 12pt between blocks; 6pt inside a list item (`li > * + *`).
  public var spacing: CGFloat = 12

  public init(_ source: String, step: TextStep = .base, color: Color = Tokens.text) {
    self.blocks = parseMarkdown(source)
    self.step = step
    self.color = color
  }

  public init(blocks: [MarkdownBlock], step: TextStep, color: Color, spacing: CGFloat = 12) {
    self.blocks = blocks
    self.step = step
    self.color = color
    self.spacing = spacing
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: spacing) {
      ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
        BlockView(block: block, step: step, color: color)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}
