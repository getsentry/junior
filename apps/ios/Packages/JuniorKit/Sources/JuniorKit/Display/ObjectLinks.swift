import Foundation

/// The linked work of one Thread, by link and by card reference, so
/// its transcript shows each object's saved title and state
/// (`display-text/knownObjects.ts`).
public struct KnownObjects: Sendable, Equatable {
  private let byURL: [String: LinkedWork]
  private let byRef: [String: LinkedWork]

  public init(_ linkedWork: [LinkedWork] = []) {
    var byURL: [String: LinkedWork] = [:]
    var byRef: [String: LinkedWork] = [:]
    // The newest entry comes first, so it wins.
    for work in linkedWork {
      if let key = objectURLKey(work.url), byURL[key] == nil { byURL[key] = work }
      if byRef[work.id] == nil { byRef[work.id] = work }
    }
    self.byURL = byURL
    self.byRef = byRef
  }

  /// The object that a link points to, when it is linked work.
  public func object(at url: String) -> LinkedWork? {
    objectURLKey(url).flatMap { byURL[$0] }
  }

  /// The objects of a message's cards. A card whose object is not linked
  /// work, such as one with no link, is left out.
  public func cards(_ refs: [MessageCardRef]?) -> [LinkedWork] {
    var seen = Set<String>()
    return (refs ?? []).compactMap { ref in
      let id = "\(ref.plugin.rawValue):\(ref.key.rawValue)"
      guard let work = byRef[id], seen.insert(work.id).inserted else { return nil }
      return work
    }
  }

  /// The object of a paragraph that is only a bare link, maybe in `<…>`. The
  /// transcript shows it as a card row instead of the link.
  public func standaloneObject(_ paragraph: String) -> LinkedWork? {
    var text = normalizeSlackLinks(paragraph).trimmingCharacters(in: .whitespaces)
    if text.hasPrefix("<"), text.hasSuffix(">") { text = String(text.dropFirst().dropLast()) }
    guard text.hasPrefix("http://") || text.hasPrefix("https://"),
      !text.contains(where: { $0.isWhitespace || $0 == "<" || $0 == ">" })
    else { return nil }
    return object(at: text)
  }

  /// Markdown with each bare link to linked work turned into a link named
  /// for its object, such as `[Fix the retry (#35)](…)`. Code spans and links
  /// that already have their own text stay as they are.
  public func titlingLinks(in markdown: String) -> String {
    guard !byURL.isEmpty, markdown.contains("http") else { return markdown }
    let source = normalizeSlackLinks(markdown)
    // Odd segments between backticks are code.
    let segments = source.split(separator: "`", omittingEmptySubsequences: false)
    return segments.enumerated().map { index, segment -> String in
      guard index.isMultiple(of: 2) else { return String(segment) }
      // A link right after `(`, `[`, `<`, or `|` is part of other Markdown.
      return String(segment).replacing(/(^|[^(\[<|\w\/])(https?:\/\/[^\s<>()\[\]]+)/) { match in
        var url = String(match.output.2)
        // Trailing punctuation ends the sentence, not the link, as in GFM.
        var tail = ""
        while let last = url.last, ".,;:!?'\"".contains(last) {
          tail.insert(url.removeLast(), at: tail.startIndex)
        }
        guard let work = object(at: url) else { return String(match.output.0) }
        return "\(match.output.1)[\(escapedMarkdown(work.linkText))](\(url))\(tail)"
      }
    }.joined(separator: "`")
  }
}

/// The key that matches a link to the link that a plugin saved. Only a
/// trailing slash is dropped: a link to a comment is a different link.
public func objectURLKey(_ url: String) -> String? {
  guard var components = URLComponents(string: url),
    let scheme = components.scheme?.lowercased(), scheme == "http" || scheme == "https",
    components.host?.isEmpty == false
  else { return nil }
  components.scheme = scheme
  components.host = components.host?.lowercased()
  while components.path.hasSuffix("/") { components.path.removeLast() }
  return components.string
}

private func escapedMarkdown(_ text: String) -> String {
  var output = ""
  for character in text {
    if "\\[]*_`~<>".contains(character) { output.append("\\") }
    output.append(character)
  }
  return output
}

// A long title would fill a sentence. The card shows all of it.
private let maxLinkTitleCharacters = 80

extension LinkedWork {
  /// The text of a link to this object in running text (`objectLinkText`):
  /// its title, then its short label, such as "Fix the retry (#35)".
  public var linkText: String {
    guard objectType != .message, let title else { return label }
    var shown = title
    if shown.count > maxLinkTitleCharacters {
      shown = String(shown.prefix(maxLinkTitleCharacters - 1))
      while shown.last?.isWhitespace == true { shown.removeLast() }
      shown += "…"
    }
    // A label that is the start of the title adds nothing.
    let labelStart = label.hasSuffix("…") ? String(label.dropLast()) : label
    return title.hasPrefix(labelStart) ? shown : "\(shown) (\(shortLabel))"
  }

  /// The label without its repository, such as `#35` for
  /// `getsentry/junior#35`.
  private var shortLabel: String {
    guard let hash = label.lastIndex(of: "#"), hash > label.startIndex, label[..<hash].contains("/") else {
      return label
    }
    return String(label[hash...])
  }

  /// The name of its type, such as "Code change" (`objectTypeLabels`).
  public var typeLabel: String {
    let raw = objectType.rawValue
    return switch objectType {
    case .task: "Ticket"
    case .codeChange: "Code change"
    case .calendarEvent: "Calendar event"
    case .webPage: "Web page"
    default: raw.prefix(1).uppercased() + raw.dropFirst().replacingOccurrences(of: "_", with: " ")
    }
  }
}
