import Foundation
import Testing
@testable import JuniorKit

let server = JuniorServer(baseURL: URL(string: "https://junior.example.com")!)

func credentials(
  access: AccessToken = "a1", refresh: RefreshToken? = "r1", expiresIn: TimeInterval = 3600, api: JuniorAPI = .mcp
) -> OAuthCredentials {
  OAuthCredentials(
    server: server, clientID: "https://example.com/client.json",
    tokenEndpoint: URL(string: "https://junior.example.com/api/mcp/oauth/token")!, accessToken: access,
    refreshToken: refresh, expiresAt: Date().addingTimeInterval(expiresIn), scope: nil, api: api)
}

let emptyFeed = #"{"jsonrpc":"2.0","id":1,"result":{"content":[],"structuredContent":{"threads":[]}}}"#

let notFound =
  #"{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"Thread not found."}],"isError":true}}"#

let tokens = #"{"access_token":"a2","token_type":"Bearer","expires_in":3600,"refresh_token":"r2"}"#

@Suite(.serialized) struct JuniorClientTests {
  @Test func pkceChallengeMatchesRFC7636() {
    #expect(
      codeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
  }

  @Test func callsATool() async throws {
    let session = StubServer.serve { _ in (200, emptyFeed) }
    let client = JuniorClient(server: server, store: MemoryStore(credentials()), session: session)
    let list = try await client.call(.searchThreads, ["status": "archived"], as: ThreadList.self)
    #expect(list.threads.isEmpty)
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
    let client = JuniorClient(
      server: server, store: MemoryStore(credentials()),
      transport: { request in
        let body = try JSONDecoder().decode(JSONValue.self, from: request.httpBody ?? Data())
        let version = body["id"]?.number.flatMap { versions[Int($0)] }
        let response = HTTPURLResponse(
          url: request.url!, statusCode: 200, httpVersion: nil,
          headerFields: version.map { ["x-junior-version": $0] })!
        return (Data(emptyFeed.utf8), response)
      })
    _ = try await client.call(.searchThreads, as: ThreadList.self)
    #expect(await client.serverVersion == "0.314.0")
    // A response without the header, such as from an older deploy, keeps it.
    _ = try await client.call(.searchThreads, as: ThreadList.self)
    #expect(await client.serverVersion == "0.314.0")
    _ = try await client.call(.searchThreads, as: ThreadList.self)
    #expect(await client.serverVersion == "0.315.0")
  }

  @Test func readsTheServerVersionFromARESTResponse() async throws {
    let client = JuniorClient(
      server: server, store: MemoryStore(credentials(api: .rest)),
      transport: { request in
        let response = HTTPURLResponse(
          url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["x-junior-version": "0.320.0"])!
        return (Data(#"{"email":"a@example.com"}"#.utf8), response)
      })
    let info = try await client.serverInfo()
    #expect(info.version == "0.320.0")
    #expect(await client.serverVersion == "0.320.0")
  }

  @Test func callsAToolsRESTRoute() async throws {
    let session = StubServer.serve { _ in (200, #"{"email":"a@example.com","name":"Ada"}"#) }
    let client = JuniorClient(server: server, store: MemoryStore(credentials(api: .rest)), session: session)
    let user = try await client.call(.getCurrentUser, as: CurrentUser.self)
    #expect(user == CurrentUser(email: "a@example.com", name: "Ada"))
    let request = try #require(StubServer.requests.first)
    #expect(request.url.absoluteString == "https://junior.example.com/api/people/me")
    #expect(request.headers["Authorization"] == "Bearer a1")
  }

  @Test func leavesAThreadOnTheRESTAPI() throws {
    let request = try Tool.leaveThread.restRoute.request(base: server.baseURL, arguments: ["threadId": "t1"])
    #expect(request.httpMethod == "DELETE")
    #expect(request.url?.path() == "/api/threads/t1/participants/me")
  }

  @Test func readsARESTResponseAsTheMCPResultKeyThatWrapsIt() async throws {
    let item =
      #"{"id":"i1","kind":"notice","status":"open","title":"T","body":"B","assignedToEveryone":true,"assignees":[],"canAct":true,"needsViewer":false,"threadIds":[],"createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"}"#
    let session = StubServer.serve { _ in (200, item) }
    let client = JuniorClient(server: server, store: MemoryStore(credentials(api: .rest)), session: session)
    let result = try await client.call(.getInboxItem, ["id": "i1"], as: InboxItemResult.self)
    #expect(result.item.id == "i1" && result.item.url == "https://junior.example.com/inbox?item=i1")
    #expect(StubServer.requests.first?.url.absoluteString == "https://junior.example.com/api/inbox-items/i1")
  }

  @Test func readsAnAutomationAndItsRunsFromTwoRESTRoutes() async throws {
    let automation =
      ##"{"kind":"scheduled","id":"a1","title":"Digest","task":{"kind":"instruction","instruction":"Sum up"},"status":"active","schedule":"0 9 * * 1","timezone":"UTC","destination":{"channelId":"C1","label":"#eng","teamId":"T1","visibility":"public"},"createdBy":"Ada","ownedByViewer":true}"##
    let executions =
      #"{"executionDays":[],"truncated":false,"executions":[{"executionId":"e1","executedAt":"2026-01-01T09:00:00.000Z","status":"failed","error":"Boom","threadId":"t1","totalTokens":12}]}"#
    let session = StubServer.serve { request in
      request.url.path.hasSuffix("/executions") ? (200, executions) : (200, automation)
    }
    let client = JuniorClient(server: server, store: MemoryStore(credentials(api: .rest)), session: session)
    let detail = try await client.call(.getAutomation, ["id": "a1"], as: AutomationDetail.self)
    #expect(detail.automation.trigger == "0 9 * * 1 (UTC)")
    #expect(detail.runs == [AutomationRun(executedAt: Timestamp(raw: "2026-01-01T09:00:00.000Z"), status: "failed", error: "Boom", threadId: "t1")])
    #expect(StubServer.requests.map(\.url.path) == ["/api/automations/a1", "/api/automations/a1/executions"])
  }

  @Test func restRefusalsCarryTheirMessage() async {
    let session = StubServer.serve { _ in (404, #"{"error":"Thread not found."}"#) }
    let client = JuniorClient(server: server, store: MemoryStore(credentials(api: .rest)), session: session)
    await #expect(throws: JuniorAPIError.tool("Thread not found.")) {
      try await client.call(.getCurrentUser, as: CurrentUser.self)
    }
  }

  @Test func toolErrorsCarryTheirMessage() async {
    let session = StubServer.serve { _ in (200, notFound) }
    let client = JuniorClient(server: server, store: MemoryStore(credentials()), session: session)
    await #expect(throws: JuniorAPIError.tool("Thread not found.")) {
      try await client.call(.getThread, ["threadId": "x"], as: ThreadState.self)
    }
  }

  @Test func sendsTheTokenOnlyForAPhotoOnThisServer() async throws {
    let session = StubServer.serve { _ in (200, "photo") }
    let client = JuniorClient(server: server, store: MemoryStore(credentials()), session: session)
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

  @Test func readsPhotosFromTheRESTPathOnARESTSignIn() async throws {
    let session = StubServer.serve { _ in (200, "photo") }
    let client = JuniorClient(server: server, store: MemoryStore(credentials(api: .rest)), session: session)
    #expect(try await client.photo("/api/people/avatars/U1?v=abc") == Data("photo".utf8))
    await #expect(throws: JuniorAPIError.self) { try await client.photo("/api/mcp/avatars/U1") }
    #expect(StubServer.requests.map(\.url.path) == ["/api/people/avatars/U1"])
  }

  @Test func endsAnMCPSignInOnlyOnceItsServerServesTheRESTAPI() async throws {
    let metadata = #"{"resource":"https://junior.example.com/api","authorization_servers":["https://junior.example.com"]}"#
    let plain = StubServer.serve { _ in (404, "{}") }
    let staying = MemoryStore(credentials())
    #expect(await JuniorClient(server: server, store: staying, session: plain).endMCPSignInOnRESTServer() == false)
    #expect(staying.load() != nil)

    let rest = StubServer.serve { _ in (200, metadata) }
    let leaving = MemoryStore(credentials())
    #expect(await JuniorClient(server: server, store: leaving, session: rest).endMCPSignInOnRESTServer())
    #expect(leaving.load() == nil)
    #expect(StubServer.requests.last?.url.path == "/.well-known/oauth-protected-resource/api")

    let signedInToREST = MemoryStore(credentials(api: .rest))
    #expect(await JuniorClient(server: server, store: signedInToREST, session: rest).endMCPSignInOnRESTServer() == false)
  }

  @Test func uploadsAFileToItsSignedTargetWithoutTheToken() async throws {
    let reserved =
      #"{"jsonrpc":"2.0","id":1,"result":{"content":[],"structuredContent":{"uploadId":"u1","target":{"method":"PUT","url":"https://blob.example.com/u1?sig=s","headers":{"x-content-type":"image/jpeg"}}}}}"#
    let session = StubServer.serve { request in
      request.url.host == "blob.example.com" ? (200, "") : (200, reserved)
    }
    let client = JuniorClient(server: server, store: MemoryStore(credentials()), session: session)
    let file = AttachmentFile(data: Data("jpeg".utf8), filename: "image-1.jpg", contentType: "image/jpeg")
    let id = try await client.upload(file, threadId: "c1", idempotencyKey: "k1")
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
    let client = JuniorClient(
      server: server, store: MemoryStore(credentials()), session: session,
      reportError: { error, call in reports.append(error, call: call) })
    _ = try? await client.call(.getThread, ["threadId": "x"], as: ThreadState.self)
    #expect(reports.calls.isEmpty)
    _ = try? await client.call(.searchThreads, as: ThreadList.self)
    #expect(reports.calls == ["searchThreads"])
  }

  @Test func refreshesOnceAfter401() async throws {
    let session = StubServer.serve { request in
      if request.url.path == "/api/mcp/oauth/token" { return (200, tokens) }
      return request.headers["Authorization"] == "Bearer a2" ? (200, emptyFeed) : (401, "")
    }
    let store = MemoryStore(credentials())
    let client = JuniorClient(server: server, store: store, session: session)
    _ = try await client.call(.searchThreads, as: ThreadList.self)
    let refresh = try #require(StubServer.requests.first { $0.url.path == "/api/mcp/oauth/token" })
    #expect(refresh.form["grant_type"] == "refresh_token")
    #expect(refresh.form["refresh_token"] == "r1")
    #expect(refresh.form["client_id"] == "https://example.com/client.json")
    #expect(refresh.form["resource"] == "https://junior.example.com/api/mcp")
    #expect(store.load()?.refreshToken == "r2")
  }

  @Test func usesTokensThatAnotherProcessSavedInsteadOfRefreshing() async throws {
    let session = StubServer.serve { request in
      if request.url.path == "/api/mcp/oauth/token" { return (200, tokens) }
      return request.headers["Authorization"] == "Bearer a3" ? (200, emptyFeed) : (401, "")
    }
    let store = MemoryStore(credentials())
    let client = JuniorClient(server: server, store: store, session: session)
    // The share extension refreshed, so r1 is spent.
    store.save(credentials(access: "a3", refresh: "r3"))
    _ = try await client.call(.searchThreads, as: ThreadList.self)
    #expect(!StubServer.requests.contains { $0.url.path == "/api/mcp/oauth/token" })
    #expect(store.load()?.refreshToken == "r3")
  }

  @Test func concurrentCallsSpendOneRefreshToken() async throws {
    let session = StubServer.serve { request in
      request.url.path == "/api/mcp/oauth/token" ? (200, tokens) : (200, emptyFeed)
    }
    let client = JuniorClient(server: server, store: MemoryStore(credentials(expiresIn: 10)), session: session)
    try await withThrowingTaskGroup(of: Void.self) { group in
      for _ in 0..<5 {
        group.addTask { _ = try await client.call(.searchThreads, as: ThreadList.self) }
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
    let client = JuniorClient(server: server, store: store, session: session)
    await #expect(throws: JuniorAPIError.signedOut) {
      try await client.call(.searchThreads, as: ThreadList.self)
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
    #expect(exchange.form["code_verifier"].map { codeChallenge(CodeVerifier(rawValue: $0)) } == value("code_challenge"))
    #expect(exchange.form["redirect_uri"] == "http://127.0.0.1:5555/callback")
  }

  @Test func signsInToTheRESTAPIWhenTheServerDescribesIt() async throws {
    let resource =
      #"{"resource":"https://junior.example.com/api","authorization_servers":["https://junior.example.com/api/oauth"]}"#
    let metadata =
      #"{"issuer":"https://junior.example.com/api/oauth","authorization_endpoint":"https://junior.example.com/api/oauth/authorize","token_endpoint":"https://junior.example.com/api/oauth/token"}"#
    let session = StubServer.serve { request in
      switch request.url.path {
      case "/.well-known/oauth-protected-resource/api": (200, resource)
      case "/.well-known/oauth-authorization-server/api/oauth": (200, metadata)
      default: (200, tokens)
      }
    }
    let oauth = OAuthClient(server: server, clientID: "https://example.com/client.json", session: session)
    let signIn = try await oauth.begin(redirectURI: "http://127.0.0.1:5555/callback")
    let query = URLComponents(url: signIn.authorizeURL, resolvingAgainstBaseURL: false)!.queryItems!
    func value(_ name: String) -> String? { query.first { $0.name == name }?.value }
    #expect(value("resource") == "https://junior.example.com/api")
    #expect(value("scope") == "api")
    let signedIn = try await oauth.finish(
      signIn,
      callback: URL(
        string:
          "http://127.0.0.1:5555/callback?code=c&state=\(value("state")!)&iss=https%3A%2F%2Fjunior.example.com%2Fapi%2Foauth")!)
    #expect(signedIn.api == .rest)
    #expect(signedIn.tokenEndpoint.absoluteString == "https://junior.example.com/api/oauth/token")
    let exchange = try #require(StubServer.requests.last)
    #expect(exchange.url.path == "/api/oauth/token")
    #expect(exchange.form["resource"] == "https://junior.example.com/api")
  }

  @Test func readsSignInsSavedBeforeTheRESTAPIAsMCP() throws {
    let saved = try JSONEncoder().encode(credentials())
    var object = try JSONDecoder().decode([String: JSONValue].self, from: saved)
    object["api"] = nil
    let old = try JSONDecoder().decode(OAuthCredentials.self, from: JSONEncoder().encode(object))
    #expect(old.api == .mcp)
  }

  @Test func restRequestsFillThePathAndSendTheRest() throws {
    let base = URL(string: "https://junior.example.com")!
    let read = try RESTRoute("GET", "/api/threads/:threadId/state").request(
      base: base, arguments: ["threadId": "t 1", "after": "a+b", "includeReasoning": true, "limit": 30])
    #expect(read.httpMethod == "GET")
    #expect(
      read.url?.absoluteString
        == "https://junior.example.com/api/threads/t%201/state?after=a%2Bb&includeReasoning=true&limit=30")
    #expect(read.httpBody == nil)
    let write = try RESTRoute("PATCH", "/api/threads/:threadId").request(
      base: base, arguments: ["threadId": "t1", "title": "Hi"])
    #expect(write.url?.absoluteString == "https://junior.example.com/api/threads/t1")
    #expect(write.value(forHTTPHeaderField: "Content-Type") == "application/json")
    let body = try JSONDecoder().decode(JSONValue.self, from: write.httpBody ?? Data())
    #expect(body == .object(["title": "Hi"]))
  }
}

/// The calls that an `JuniorClient` reported.
final class Reports: @unchecked Sendable {
  private let lock = NSLock()
  private var recorded: [String] = []
  var calls: [String] { lock.withLock { recorded } }
  func append(_ error: JuniorAPIError, call: String) { lock.withLock { recorded.append(call) } }
}
