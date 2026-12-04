import Foundation

enum CodeLanguage: Equatable {
  case sql, shell, javascript, python, swift, json, yaml, go, rust, other

  init(_ name: String?) {
    switch name?.lowercased() {
    case "sql", "postgres", "postgresql", "mysql", "sqlite": self = .sql
    case "sh", "bash", "zsh", "shell", "console", "shellscript": self = .shell
    case "js", "javascript", "ts", "typescript", "tsx", "jsx", "mjs", "cjs": self = .javascript
    case "py", "python": self = .python
    case "swift": self = .swift
    case "json", "jsonc", "json5": self = .json
    case "yaml", "yml", "toml": self = .yaml
    case "go", "golang": self = .go
    case "rs", "rust": self = .rust
    default: self = .other
    }
  }

  var caseInsensitive: Bool { self == .sql }
  var capitalizedTypes: Bool { [.javascript, .swift, .go, .rust].contains(self) }
  var blockComments: Bool { [.sql, .javascript, .swift, .go, .rust, .other].contains(self) }

  var lineComments: [String] {
    switch self {
    case .sql: ["--"]
    case .shell, .python, .yaml: ["#"]
    case .json: []
    case .javascript, .swift, .go, .rust, .other: ["//"]
    }
  }

  var quotes: Set<Character> {
    switch self {
    case .javascript: ["\"", "'", "`"]
    case .json, .swift, .go, .rust: ["\""]
    default: ["\"", "'"]
    }
  }

  var constants: Set<String> {
    ["true", "false", "null", "nil", "None", "True", "False", "undefined", "NULL", "TRUE", "FALSE"]
  }

  var keywords: Set<String> {
    switch self {
    case .sql:
      [
        "SELECT", "FROM", "WHERE", "AND", "OR", "NOT", "IN", "IS", "AS", "ON", "JOIN", "LEFT", "RIGHT",
        "INNER", "OUTER", "FULL", "CROSS", "GROUP", "BY", "ORDER", "HAVING", "LIMIT", "OFFSET", "ASC",
        "DESC", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "TABLE", "INDEX",
        "DROP", "ALTER", "ADD", "DISTINCT", "UNION", "ALL", "CASE", "WHEN", "THEN", "ELSE", "END",
        "WITH", "INTERVAL", "BETWEEN", "LIKE", "EXISTS", "RETURNING", "PRIMARY", "KEY", "DEFAULT",
        "OVER", "PARTITION",
      ]
    case .shell:
      [
        "if", "then", "else", "elif", "fi", "for", "while", "do", "done", "case", "esac", "in",
        "function", "return", "export", "local", "echo", "cd", "set",
      ]
    case .javascript:
      [
        "const", "let", "var", "function", "return", "if", "else", "for", "while", "do", "switch",
        "case", "break", "continue", "new", "class", "extends", "import", "from", "export", "default",
        "async", "await", "try", "catch", "finally", "throw", "typeof", "instanceof", "in", "of",
        "type", "interface", "enum", "as", "satisfies", "this", "void", "yield", "readonly",
      ]
    case .python:
      [
        "def", "class", "return", "if", "elif", "else", "for", "while", "in", "not", "and", "or",
        "import", "from", "as", "with", "try", "except", "finally", "raise", "lambda", "yield",
        "async", "await", "pass", "break", "continue", "is", "global",
      ]
    case .swift:
      [
        "func", "let", "var", "struct", "class", "enum", "protocol", "extension", "return", "if",
        "else", "guard", "for", "while", "in", "switch", "case", "default", "import", "async",
        "await", "throws", "try", "self", "init", "public", "private", "static", "some", "any",
      ]
    case .go:
      [
        "func", "package", "import", "return", "if", "else", "for", "range", "var", "const", "type",
        "struct", "interface", "map", "chan", "go", "defer", "switch", "case", "default",
      ]
    case .rust:
      [
        "fn", "let", "mut", "pub", "struct", "enum", "impl", "trait", "use", "mod", "return", "if",
        "else", "match", "for", "while", "loop", "in", "async", "await", "self", "Self", "where",
      ]
    case .json, .yaml, .other:
      []
    }
  }
}
