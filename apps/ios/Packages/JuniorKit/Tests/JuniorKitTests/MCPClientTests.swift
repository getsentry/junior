import Foundation
import Testing
@testable import JuniorKit

let server = JuniorServer(baseURL: URL(string: "https://junior.example.com")!)

func credentials(access: String = "a1", refresh: String? = "r1", expiresIn: TimeInterval = 3600) -> OAuthCredentials {
  OAuthCredentials(
    server: server, clientID: "https://example.com/client.json",
    tokenEndpoint: URL(string: "https://junior.example.com/api/mcp/oauth/token")!, accessToken: access,
    refreshToken: refresh, expiresAt: Date().addingTimeInterval(expiresIn), scope: nil)
}

let emptyFeed = #"{"jsonrpc":"2.0","id":1,"result":{"content":[],"structuredContent":{"threads":[]}}}"#

let notFound =
  #"{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"Conversation not found."}],"isError":true}}"#

/// The tool error that MCP returns for a tool the server does not have.
func unknownTool(_ name: String) -> String {
  #"{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"MCP error -32602: Tool "#
    + name + #" not found"}],"isError":true}}"#
}

/// A tool result that names the tool that answered.
func named(_ name: String) -> String {
  #"{"jsonrpc":"2.0","id":1,"result":{"content":[],"structuredContent":{"name":""# + name + #""}}}"#
}

let tokens = #"{"access_token":"a2","token_type":"Bearer","expires_in":3600,"refresh_token":"r2"}"#

@Suite(.serialized) struct MCPClientTests {
  @Test func pkceChallengeMatchesRFC7636() {
    #expect(
      codeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
  }

  @Test func callsATool() async throws {
    let session = StubServer.serve { _ in (200, emptyFeed) }
    let client = MCPClient(server: server, store: MemoryStore(credentials()), session: session)
    let list = try await client.call("searchThreads", ["status": "archived"], as: ConversationList.self)
    #expect(list.conversations.isEmpty)
    let request = try #require(StubServer.requests.first)
    #expect(request.url.absoluteString == "https://junior.example.com/api/mcp")
    #expect(request.headers["Authorization"] == "Bearer a1")
    #expect(request.headers["Accept"] == "application/json, text/event-stream")
    let body = try JSONDecoder().decode(JSONValue.self, from: request.body)
    #expect(body["method"]?.string == "tools/call")
    #expect(body["params"]?["name"]?.string == "searchThreads")
    #expect(body["params"]?["arguments"]?["status"]?.string == "archived")
  }

  @Test func keepsTheServerVersionFromTheLastResponse() async throws {
    // Keyed by JSON-RPC id, which counts up from 1.
    let versions: [Int: String] = [1: "0.314.0", 3: "0.315.0"]
    let client = MCPClient(
      server: server, store: MemoryStore(credentials()),
      transport: { request in
        let body = try JSONDecoder().decode(JSONValue.self, from: request.httpBody ?? Data())
        let version = body["id"]?.number.flatMap { versions[Int($0)] }
        let response = HTTPURLResponse(
          url: request.url!, statusCode: 200, httpVersion: nil,
          headerFields: version.map { ["x-junior-version": $0] })!
        return (Data(emptyFeed.utf8), response)
      })
    _ = try await client.call("searchThreads", as: ConversationList.self)
    #expect(await client.serverVersion == "0.314.0")
    // A response without the header, such as from an older deploy, keeps it.
    _ = try await client.call("searchThreads", as: ConversationList.self)
    #expect(await client.serverVersion == "0.314.0")
    _ = try await client.call("searchThreads", as: ConversationList.self)
    #expect(await client.serverVersion == "0.315.0")
  }

  @Test func callsAServerBefore0341ByConversationNames() async throws {
    let session = StubServer.serve { request in
      let body = try! JSONDecoder().decode(JSONValue.self, from: request.body)
      let name = body["params"]?["name"]?.string ?? ""
      return (200, name.contains("Thread") ? unknownTool(name) : named(name))
    }
    let client = MCPClient(server: server, store: MemoryStore(credentials()), session: session)
    let arguments: [String: JSONValue] = ["threads": .array([.object(["threadId": "c1"])])]
    _ = try await client.call("archiveThreads", arguments, as: JSONValue.self)
    _ = try await client.call("archiveThreads", arguments, as: JSONValue.self)
    let bodies = try StubServer.requests.map { try JSONDecoder().decode(JSONValue.self, from: $0.body) }
    let names = bodies.map { $0["params"]?["name"]?.string }
    #expect(names == ["archiveThreads", "archiveConversations", "archiveConversations"])
    let sent = try #require(bodies.last?["params"]?["arguments"])
    #expect(sent["threads"]?.array?.first?["threadId"]?.string == "c1")
    #expect(sent["conversations"]?.array?.first?["conversationId"]?.string == "c1")
  }

  @Test func usesThreadNamesAgainOnceTheServerHasThem() async throws {
    // Keyed by JSON-RPC id, which counts up from 1: the server updates
    // after the third request.
    let client = MCPClient(
      server: server, store: MemoryStore(credentials()),
      transport: { request in
        let body = try JSONDecoder().decode(JSONValue.self, from: request.httpBody ?? Data())
        let name = body["params"]?["name"]?.string ?? ""
        let updated = (body["id"]?.number ?? 0) > 3
        let text = name.contains("Thread") == updated ? named(name) : unknownTool(name)
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        return (Data(text.utf8), response)
      })
    var called: [String?] = []
    for _ in 0..<4 {
      let result = try await client.call("pinThread", as: JSONValue.self)
      called.append(result["name"]?.string)
    }
    #expect(called == ["pinConversation", "pinConversation", "pinThread", "pinThread"])
  }

  @Test func toolErrorsCarryTheirMessage() async {
    let session = StubServer.serve { _ in (200, notFound) }
    let client = MCPClient(server: server, store: MemoryStore(credentials()), session: session)
    await #expect(throws: JuniorAPIError.tool("Conversation not found.")) {
      try await client.call("getThread", ["threadId": "x"], as: ConversationState.self)
    }
  }

  @Test func sendsTheTokenOnlyForAPhotoOnThisServer() async throws {
    let session = StubServer.serve { _ in (200, "photo") }
    let client = MCPClient(server: server, store: MemoryStore(credentials()), session: session)
    let photo = try await client.photo("/api/mcp/avatars/U1?v=abc")
    #expect(photo == Data("photo".utf8))
    let request = try #require(StubServer.requests.first)
    #expect(request.url.absoluteString == "https://junior.example.com/api/mcp/avatars/U1?v=abc")
    #expect(request.headers["Authorization"] == "Bearer a1")
    for path in ["https://evil.example.com/api/mcp/avatars/U1", "/api/people/avatars/U1"] {
      await #expect(throws: JuniorAPIError.self) { try await client.photo(path) }
    }
    #expect(StubServer.requests.count == 1)
  }

  @Test func uploadsAFileToItsSignedTargetWithoutTheToken() async throws {
    let reserved =
      #"{"jsonrpc":"2.0","id":1,"result":{"content":[],"structuredContent":{"uploadId":"u1","target":{"method":"PUT","url":"https://blob.example.com/u1?sig=s","headers":{"x-content-type":"image/jpeg"}}}}}"#
    let session = StubServer.serve { request in
      request.url.host == "blob.example.com" ? (200, "") : (200, reserved)
    }
    let client = MCPClient(server: server, store: MemoryStore(credentials()), session: session)
    let file = AttachmentFile(data: Data("jpeg".utf8), filename: "image-1.jpg", contentType: "image/jpeg")
    let id = try await client.upload(file, conversationId: "c1", idempotencyKey: "k1")
    #expect(id == "u1")
    let reserve = try JSONDecoder().decode(JSONValue.self, from: StubServer.requests[0].body)
    #expect(reserve["params"]?["name"]?.string == "createAttachmentUpload")
    #expect(reserve["params"]?["arguments"]?["bytes"]?.number == 4)
    #expect(reserve["params"]?["arguments"]?["threadId"]?.string == "c1")
    #expect(reserve["params"]?["arguments"]?["idempotencyKey"]?.string == "k1")
    let put = StubServer.requests[1]
    #expect(put.url.absoluteString == "https://blob.example.com/u1?sig=s")
    #expect(put.headers["x-content-type"] == "image/jpeg")
    #expect(put.headers["Authorization"] == nil)
    #expect(put.body == file.data)
  }

  @Test func reportsOnlyFailuresThatPointToABug() async {
    let session = StubServer.serve { request in
      let body = try? JSONDecoder().decode(JSONValue.self, from: request.body)
      return body?["params"]?["name"]?.string == "getThread"
        ? (200, notFound)
        : (200, #"{"jsonrpc":"2.0","id":1,"result":{"content":[],"structuredContent":{}}}"#)
    }
    let reports = Reports()
    let client = MCPClient(
      server: server, store: MemoryStore(credentials()), session: session,
      reportError: { error, call in reports.append(error, call: call) })
    _ = try? await client.call("getThread", ["threadId": "x"], as: ConversationState.self)
    #expect(reports.calls.isEmpty)
    _ = try? await client.call("searchThreads", as: ConversationList.self)
    #expect(reports.calls == ["searchThreads"])
  }

  @Test func refreshesOnceAfter401() async throws {
    let session = StubServer.serve { request in
      if request.url.path == "/api/mcp/oauth/token" { return (200, tokens) }
      return request.headers["Authorization"] == "Bearer a2" ? (200, emptyFeed) : (401, "")
    }
    let store = MemoryStore(credentials())
    let client = MCPClient(server: server, store: store, session: session)
    _ = try await client.call("searchThreads", as: ConversationList.self)
    let refresh = try #require(StubServer.requests.first { $0.url.path == "/api/mcp/oauth/token" })
    #expect(refresh.form["grant_type"] == "refresh_token")
    #expect(refresh.form["refresh_token"] == "r1")
    #expect(refresh.form["client_id"] == "https://example.com/client.json")
    #expect(refresh.form["resource"] == "https://junior.example.com/api/mcp")
    #expect(store.load()?.refreshToken == "r2")
  }

  @Test func concurrentCallsSpendOneRefreshToken() async throws {
    let session = StubServer.serve { request in
      request.url.path == "/api/mcp/oauth/token" ? (200, tokens) : (200, emptyFeed)
    }
    let client = MCPClient(server: server, store: MemoryStore(credentials(expiresIn: 10)), session: session)
    try await withThrowingTaskGroup(of: Void.self) { group in
      for _ in 0..<5 {
        group.addTask { _ = try await client.call("searchThreads", as: ConversationList.self) }
      }
      try await group.waitForAll()
    }
    #expect(StubServer.requests.filter { $0.url.path == "/api/mcp/oauth/token" }.count == 1)
    #expect(
      StubServer.requests.filter { $0.url.path == "/api/mcp" }.allSatisfy { $0.headers["Authorization"] == "Bearer a2" }
    )
  }

  @Test func rejectedRefreshSignsOut() async {
    let session = StubServer.serve { request in
      request.url.path == "/api/mcp/oauth/token"
        ? (400, #"{"error":"invalid_grant","error_description":"Expired."}"#) : (401, "")
    }
    let store = MemoryStore(credentials())
    let client = MCPClient(server: server, store: store, session: session)
    await #expect(throws: JuniorAPIError.signedOut) {
      try await client.call("searchThreads", as: ConversationList.self)
    }
    #expect(store.load() == nil)
    #expect(await client.isSignedIn == false)
  }

  @Test func signInChecksTheResponse() async throws {
    let metadata =
      #"{"issuer":"https://junior.example.com","authorization_endpoint":"https://junior.example.com/api/mcp/oauth/authorize","token_endpoint":"https://junior.example.com/api/mcp/oauth/token"}"#
    let session = StubServer.serve { request in
      request.url.path.hasPrefix("/.well-known") ? (200, metadata) : (200, tokens)
    }
    let oauth = OAuthClient(server: server, clientID: "https://example.com/client.json", session: session)
    let signIn = try await oauth.begin(redirectURI: "http://127.0.0.1:5555/callback")
    let query = URLComponents(url: signIn.authorizeURL, resolvingAgainstBaseURL: false)!.queryItems!
    func value(_ name: String) -> String? { query.first { $0.name == name }?.value }
    #expect(value("code_challenge_method") == "S256")
    #expect(value("resource") == "https://junior.example.com/api/mcp")
    #expect(value("scope")?.contains("conversations:write") == true)

    await #expect(throws: JuniorAPIError.signIn("The sign-in response did not match.")) {
      try await oauth.finish(signIn, callback: URL(string: "http://127.0.0.1:5555/callback?code=c&state=wrong")!)
    }
    await #expect(throws: JuniorAPIError.signIn("You did not allow access.")) {
      try await oauth.finish(
        signIn, callback: URL(string: "http://127.0.0.1:5555/callback?error=access_denied&state=\(value("state")!)")!)
    }
    let signedIn = try await oauth.finish(
      signIn,
      callback: URL(
        string: "http://127.0.0.1:5555/callback?code=c&state=\(value("state")!)&iss=https%3A%2F%2Fjunior.example.com")!)
    #expect(signedIn.accessToken == "a2")
    let exchange = try #require(StubServer.requests.last)
    #expect(exchange.form["code_verifier"].map(codeChallenge) == value("code_challenge"))
    #expect(exchange.form["redirect_uri"] == "http://127.0.0.1:5555/callback")
  }
}

/// The calls that an `MCPClient` reported.
final class Reports: @unchecked Sendable {
  private let lock = NSLock()
  private var recorded: [String] = []
  var calls: [String] { lock.withLock { recorded } }
  func append(_ error: JuniorAPIError, call: String) { lock.withLock { recorded.append(call) } }
}
