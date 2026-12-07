import Foundation

/// Lets a sheet or cover present a URL with `.sheet(item:)`.
extension URL: @retroactive Identifiable {
  public var id: String { absoluteString }
}
