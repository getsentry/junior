import Foundation

/// A stretch of the final dictated text. `revised` words are not in the
/// preview that the person saw while they spoke, so the composer reveals
/// them; the other words stay in place.
public struct DictationRun: Equatable, Sendable {
  public var text: String
  public var revised: Bool

  public init(_ text: String, revised: Bool) {
    self.text = text
    self.revised = revised
  }
}

/// `dictated` after `text`, with a space between them unless one side
/// already has whitespace there.
/// `text` without `sent` at its start, for a send that ends after more
/// dictation went into the field. When the person changed the sent words,
/// the text stays as it is.
public func removingSent(_ sent: String, from text: String) -> String {
  let rest = text.drop(while: \.isWhitespace)
  guard rest.hasPrefix(sent) else { return text }
  return String(rest.dropFirst(sent.count).drop(while: \.isWhitespace))
}

public func appendDictation(_ dictated: String, to text: String) -> String {
  guard let last = text.last, let first = dictated.first else { return text + dictated }
  return last.isWhitespace || first.isWhitespace ? text + dictated : text + " " + dictated
}

/// Where dictation goes in a message: in place of the selection, or at the
/// cursor. `selection` is in UTF-16 units, as `UITextView` reports it. A
/// selection outside the text puts the dictation at the end.
public struct DictationSlot: Equatable, Sendable {
  public let before: String
  public let after: String

  public init(text: String, selection: NSRange) {
    guard let range = Range(selection, in: text) else {
      before = text
      after = ""
      return
    }
    before = String(text[..<range.lowerBound])
    after = String(text[range.upperBound...])
  }

  /// The message with `dictated` in the slot, spaced so that words do not
  /// touch, and the cursor just after `dictated`, in UTF-16 units.
  public func filled(with dictated: String) -> (text: String, cursor: Int) {
    let head = appendDictation(dictated, to: before)
    return (head + separated(after, from: head), head.utf16.count)
  }

  /// What `filled(with:)` puts between `before` and `after`: `dictated` and
  /// the spaces around it. The composer shows it at the cursor before the
  /// dictation is final.
  public func gap(for dictated: String) -> String {
    let head = appendDictation(dictated, to: before)
    let lead = String(head.utf16.dropFirst(before.utf16.count)) ?? dictated
    return separated(after, from: head) == after ? lead : lead + " "
  }
}

/// `after` with a space in front when its first word would touch the end
/// of `head`. Punctuation, such as a period, stays against `head`.
public func separated(_ after: String, from head: String) -> String {
  guard let last = head.last, let first = after.first,
    !last.isWhitespace, !first.isWhitespace, !first.isPunctuation
  else { return after }
  return " " + after
}

/// `text` without its first `count` words and the whitespace after them.
public func droppingWords(_ count: Int, from text: String) -> String {
  guard count > 0 else { return text }
  return wordTokens(text).dropFirst(count).joined()
}

/// The number of words in `text`.
public func wordCount(_ text: String) -> Int {
  text.split(whereSeparator: \.isWhitespace).count
}

/// `final` split into runs. A word is not revised when `preview` has it in
/// the same order. Joined, the runs are `final`.
public func dictationRevisions(from preview: String, to final: String) -> [DictationRun] {
  let tokens = wordTokens(final)
  let kept = keptIndices(of: tokens.map(trimmed), in: wordTokens(preview).map(trimmed))
  var runs: [DictationRun] = []
  for (index, token) in tokens.enumerated() {
    let revised = !kept.contains(index)
    if runs.last?.revised == revised {
      runs[runs.count - 1].text += token
    } else {
      runs.append(DictationRun(String(token), revised: revised))
    }
  }
  return runs
}

/// The share of words that a polish and its transcript must have in common,
/// in each direction.
private let minimumPolishShare = 0.6

/// Whether `polished` only fixes and drops words of `transcript`. It is not
/// when the model drops many words, as when it answers the text, or adds
/// many, as when it copies its own instructions into the text.
public func isPolish(_ polished: String, of transcript: String) -> Bool {
  !polished.isEmpty
    && keptWordShare(of: transcript, in: polished) >= minimumPolishShare
    && keptWordShare(of: polished, in: transcript) >= minimumPolishShare
}

/// The share of the words of `before` that `after` keeps in the same
/// order, from 0 to 1, ignoring case and punctuation. Empty `before` keeps
/// everything.
public func keptWordShare(of before: String, in after: String) -> Double {
  let words = wordTokens(before).map(folded)
  guard !words.isEmpty else { return 1 }
  return Double(keptIndices(of: words, in: wordTokens(after).map(folded)).count) / Double(words.count)
}

/// Each word with the whitespace after it. Leading whitespace goes with
/// the first word.
private func wordTokens(_ text: String) -> [Substring] {
  var tokens: [Substring] = []
  var start = text.startIndex
  var index = text.startIndex
  var seenWord = false
  while index < text.endIndex {
    let isSpace = text[index].isWhitespace
    if !isSpace, seenWord, text[text.index(before: index)].isWhitespace {
      tokens.append(text[start..<index])
      start = index
    }
    if !isSpace { seenWord = true }
    index = text.index(after: index)
  }
  if start < text.endIndex { tokens.append(text[start...]) }
  return tokens
}

private func trimmed(_ token: Substring) -> Substring {
  token.trimmingCharacters(in: .whitespacesAndNewlines)[...]
}

private func folded(_ token: Substring) -> Substring {
  String(token.lowercased().filter { $0.isLetter || $0.isNumber })[...]
}

/// Indices in `words` of a longest common subsequence with `other`. Past
/// `limit` cells it keeps every word, so a long dictation reveals at once.
private func keptIndices(of words: [Substring], in other: [Substring], limit: Int = 250_000) -> Set<Int> {
  guard words.count * other.count <= limit else { return Set(words.indices) }
  let columns = other.count + 1
  var lengths = [Int](repeating: 0, count: (words.count + 1) * columns)
  for i in stride(from: words.count - 1, through: 0, by: -1) {
    for j in stride(from: other.count - 1, through: 0, by: -1) {
      lengths[i * columns + j] =
        words[i] == other[j]
        ? lengths[(i + 1) * columns + j + 1] + 1
        : max(lengths[(i + 1) * columns + j], lengths[i * columns + j + 1])
    }
  }
  var kept = Set<Int>()
  var (i, j) = (0, 0)
  while i < words.count, j < other.count {
    if words[i] == other[j] {
      kept.insert(i)
      i += 1
      j += 1
    } else if lengths[(i + 1) * columns + j] >= lengths[i * columns + j + 1] {
      i += 1
    } else {
      j += 1
    }
  }
  return kept
}
