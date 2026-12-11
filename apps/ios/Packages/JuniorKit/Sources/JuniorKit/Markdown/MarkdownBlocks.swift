import Foundation

/// Parse Markdown into blocks. Single newlines inside a paragraph are kept as
/// hard breaks, as `remark-breaks` does on the web. A top-level paragraph
/// that leads with a bold-only line gets that line as a heading.
public func parseMarkdown(_ source: String) -> [MarkdownBlock] {
  splitBoldLead(parseBlocks(source))
}

/// Parse blocks without the top-level section-label rule (list items, quotes).
func parseBlocks(_ source: String) -> [MarkdownBlock] {
  let lines = source.replacingOccurrences(of: "\r\n", with: "\n")
    .split(separator: "\n", omittingEmptySubsequences: false)
    .map(String.init)
  var parser = BlockParser(lines: lines)
  return parser.parse()
}

/// A paragraph that leads with a line of only bold text reads as a heading
/// (`display-text/markdown.tsx`); the rest stays a paragraph.
func splitBoldLead(_ blocks: [MarkdownBlock]) -> [MarkdownBlock] {
  blocks.flatMap { block -> [MarkdownBlock] in
    guard case .paragraph(let text) = block else { return [block] }
    let lines = text.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false)
    var head = String(lines[0])
    // `**Gaps**:` counts too, and keeps its colon.
    let colon = head.hasSuffix("**:")
    if colon { head.removeLast() }
    guard head.hasPrefix("**"), head.hasSuffix("**"), head.count > 4,
      !head.dropFirst(2).dropLast(2).contains("**")
    else { return [block] }
    let heading = MarkdownBlock.heading(
      level: 3, text: String(head.dropFirst(2).dropLast(2)) + (colon ? ":" : ""))
    return lines.count > 1 ? [heading, .paragraph(String(lines[1]))] : [heading]
  }
}
