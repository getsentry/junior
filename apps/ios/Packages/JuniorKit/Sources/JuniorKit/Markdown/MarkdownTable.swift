import Foundation

public struct MarkdownTable: Equatable, Sendable {
  public enum Alignment: Equatable, Sendable { case leading, center, trailing }
  public var header: [String]
  public var alignments: [Alignment]
  public var rows: [[String]]
}
