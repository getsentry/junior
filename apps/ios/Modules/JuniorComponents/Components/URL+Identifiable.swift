import Foundation
import JuniorKit

/// Lets a sheet or cover present a URL with `.sheet(item:)`.
extension URL: @retroactive Identifiable {
  public var id: URLID { URLID(absoluteString) }
}

/// A URL's `absoluteString`, as its `Identifiable` id.
public enum URLIDTag {}
public typealias URLID = Tagged<URLIDTag, String>
