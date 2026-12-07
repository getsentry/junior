import Foundation

/// Split code into colored tokens. A small lexer, not a full grammar: enough
/// for the languages Junior writes most (SQL, shell, JS/TS, Python, Swift,
/// JSON, YAML, Go, Rust).
public func highlightCode(_ code: String, language: String?) -> [CodeToken] {
  let lang = CodeLanguage(language)
  var tokens: [CodeToken] = []
  let chars = Array(code)
  var i = 0

  func append(_ text: String, _ kind: CodeTokenKind) {
    if let last = tokens.last, last.kind == kind {
      tokens[tokens.count - 1].text += text
    } else {
      tokens.append(CodeToken(text: text, kind: kind))
    }
  }

  func startsWith(_ prefix: String, at index: Int) -> Bool {
    let p = Array(prefix)
    guard index + p.count <= chars.count else { return false }
    return Array(chars[index..<index + p.count]) == p
  }

  while i < chars.count {
    let c = chars[i]
    // Comments
    if lang.lineComments.contains(where: { startsWith($0, at: i) }) {
      var j = i
      while j < chars.count, chars[j] != "\n" { j += 1 }
      append(String(chars[i..<j]), .comment)
      i = j
      continue
    }
    if lang.blockComments, startsWith("/*", at: i) {
      var j = i + 2
      while j < chars.count, !(chars[j] == "*" && j + 1 < chars.count && chars[j + 1] == "/") { j += 1 }
      j = min(chars.count, j + 2)
      append(String(chars[i..<j]), .comment)
      i = j
      continue
    }
    // Strings
    if lang.quotes.contains(c) {
      var j = i + 1
      while j < chars.count {
        if chars[j] == "\\" {
          j += 2
          continue
        }
        if chars[j] == c {
          j += 1
          break
        }
        if chars[j] == "\n", c != "`" { break }
        j += 1
      }
      j = min(chars.count, j)
      let text = String(chars[i..<j])
      // JSON object keys read as properties, as in GitHub themes.
      var k = j
      while k < chars.count, chars[k] == " " { k += 1 }
      let isKey = lang == .json && k < chars.count && chars[k] == ":"
      append(text, isKey ? .property : .string)
      i = j
      continue
    }
    // Numbers
    if c.isNumber, i == 0 || !(chars[i - 1].isLetter || chars[i - 1] == "_") {
      var j = i
      while j < chars.count,
        chars[j].isNumber || chars[j] == "." || chars[j] == "_"
          || chars[j].isLetter && "xabcdefABCDEF".contains(chars[j])
      { j += 1 }
      append(String(chars[i..<j]), .number)
      i = j
      continue
    }
    // Words
    if c.isLetter || c == "_" || (c == "$" && lang == .shell) {
      var j = i + 1
      while j < chars.count, chars[j].isLetter || chars[j].isNumber || chars[j] == "_" { j += 1 }
      let word = String(chars[i..<j])
      var k = j
      while k < chars.count, chars[k] == " " { k += 1 }
      let calls = k < chars.count && chars[k] == "("
      let kind: CodeTokenKind
      if lang.keywords.contains(lang.caseInsensitive ? word.uppercased() : word) {
        kind = .keyword
      } else if lang.constants.contains(word) || (lang == .shell && c == "$") {
        kind = .number
      } else if calls {
        kind = .function
      } else if lang == .yaml, k < chars.count, chars[k] == ":" {
        kind = .property
      } else if lang.capitalizedTypes, c.isUppercase {
        kind = .type
      } else {
        kind = .plain
      }
      append(word, kind)
      i = j
      continue
    }
    append(String(c), .plain)
    i += 1
  }
  return tokens
}
