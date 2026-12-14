import JuniorKit
import SwiftUI

struct BlockView: View {
  @Environment(\.knownObjects) private var knownObjects
  let block: MarkdownBlock
  let step: TextStep
  let color: Color

  var body: some View {
    switch block {
    case .paragraph(let text):
      // A link to linked work alone in its paragraph shows as the object's
      // row (`StandaloneObject` in `markdown.tsx`).
      if let work = knownObjects.standaloneObject(text) {
        ObjectRow(work)
      } else if text.hasPrefix("**"), text.hasSuffix("**"), !text.contains("\n"), text.count > 4,
        !text.dropFirst(2).dropLast(2).contains("**")
      {
        heading(String(text.dropFirst(2).dropLast(2)), level: 3)
      } else {
        prose(knownObjects.titlingLinks(in: text))
      }
    case .heading(let level, let text):
      heading(text, level: level)
    case .code(let language, let code):
      CodeBlockView(code: code, language: language)
    case .quote(let inner):
      MarkdownView(blocks: inner, step: step, color: Tokens.textMuted)
        .padding(.leading, 12)
        .overlay(alignment: .leading) { Rectangle().fill(Tokens.border).frame(width: 2) }
    case .list(let ordered, let start, let items):
      ListBlockView(ordered: ordered, start: start, items: items, step: step, color: color)
    case .table(let table):
      TableBlockView(table: table)
    case .rule:
      Rectangle().fill(Tokens.border).frame(height: 1).padding(.vertical, 4)
    }
  }

  private func prose(_ text: String) -> some View {
    Text(styledInline(text, step: step, color: color))
      .type(step, lineHeight: 1.625)
      .fixedSize(horizontal: false, vertical: true)
      .textSelection(.enabled)
  }

  private func heading(_ text: String, level: Int) -> some View {
    let size: TextStep = level <= 2 ? .lg : step
    return Text(styledInline(text, step: size, color: Tokens.text))
      .type(size, .semibold)
      .fixedSize(horizontal: false, vertical: true)
      .accessibilityAddTraits(.isHeader)
  }
}
