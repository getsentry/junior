import Foundation

/// `MAJOR.MINOR.PATCH`, ordered by number.
public struct SemanticVersion: Comparable, Sendable {
  let parts: [Int]

  public init?(_ text: String) {
    let parts = text.split(separator: ".").map { Int($0) }
    guard parts.count == 3, !parts.contains(nil) else { return nil }
    self.parts = parts.compactMap { $0 }
  }

  public static func < (lhs: Self, rhs: Self) -> Bool { lhs.parts.lexicographicallyPrecedes(rhs.parts) }
}
