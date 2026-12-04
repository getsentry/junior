import Foundation

/// One block of GitHub-flavored Markdown, as the dashboard transcript renders
/// it (react-markdown with remark-gfm and remark-breaks). Inline text stays as
/// Markdown source; `MarkdownInline` turns it into attributed text.
public indirect enum MarkdownBlock: Equatable, Sendable {
  case paragraph(String)
  case heading(level: Int, text: String)
  case code(language: String?, code: String)
  case quote([MarkdownBlock])
  case list(ordered: Bool, start: Int, items: [MarkdownListItem])
  case table(MarkdownTable)
  case rule
}
