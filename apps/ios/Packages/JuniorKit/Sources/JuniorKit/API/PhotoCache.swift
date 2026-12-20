import CryptoKit
import Foundation

/// Profile photo bytes on disk, in one directory per server. A photo path
/// names one photo version (its `v` changes with the photo), so a file never
/// goes stale. No eviction or size limit: iOS purges Caches when it needs
/// space, and photos are small.
public struct PhotoCache: Sendable {
  private let directory: URL

  public init(
    server: JuniorServer, root: URL = URL.cachesDirectory.appending(path: "photos", directoryHint: .isDirectory)
  ) {
    directory = root.appending(path: sha256Hex(server.baseURL.absoluteString), directoryHint: .isDirectory)
  }

  /// The saved bytes for a photo path, or nil when none are saved.
  public func read(_ path: String) -> Data? {
    try? Data(contentsOf: file(path))
  }

  /// Save the bytes for a photo path, replacing the file in one step.
  public func write(_ data: Data, for path: String) throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try data.write(to: file(path), options: .atomic)
  }

  /// Delete every photo saved for this server.
  public func clear() throws {
    try FileManager.default.removeItem(at: directory)
  }

  private func file(_ path: String) -> URL {
    directory.appending(path: sha256Hex(path), directoryHint: .notDirectory)
  }
}

private func sha256Hex(_ text: String) -> String {
  SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
}
