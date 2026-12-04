import Foundation
import Testing

@testable import JuniorKit

struct PhotoCacheTests {
  @Test func keepsPhotosByPathAndServerUntilCleared() throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
    defer { try? FileManager.default.removeItem(at: root) }
    let cache = PhotoCache(server: server, root: root)
    let other = PhotoCache(server: JuniorServer(baseURL: URL(string: "https://other.example.com")!), root: root)
    let path = "/api/mcp/avatars/U1?v=abc"

    #expect(cache.read(path) == nil)
    try cache.write(Data("photo".utf8), for: path)
    try other.write(Data("other".utf8), for: path)
    #expect(cache.read(path) == Data("photo".utf8))
    #expect(cache.read("/api/mcp/avatars/U1?v=def") == nil)

    try cache.clear()
    #expect(cache.read(path) == nil)
    #expect(other.read(path) == Data("other".utf8))
  }
}
