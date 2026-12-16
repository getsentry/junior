import Foundation

/// Sends one HTTP request. `URLSession` by default; the demo answers in
/// process.
public typealias HTTPTransport = @Sendable (URLRequest) async throws -> (Data, URLResponse)

/// Receives a failed call that points to a bug, with the tool or method it
/// called. The app sends it to Sentry, so JuniorKit does not depend on Sentry.
public typealias ErrorReporter = @Sendable (JuniorAPIError, _ call: String) -> Void

/// Starts timing one call, by the tool or method it called. The app sends it
/// to Sentry as a span.
public typealias CallTracer = @Sendable (_ call: String) -> CallTrace

/// One timed call: the headers that continue its trace on the server, and
/// what ends it with the call's error, or nil when it worked.
public struct CallTrace: Sendable {
  public let headers: [String: String]
  public let finish: @Sendable (_ error: (any Error)?) -> Void

  public init(headers: [String: String], finish: @escaping @Sendable (_ error: (any Error)?) -> Void) {
    self.headers = headers
    self.finish = finish
  }
}

/// Client for Junior. A sign-in to the REST API calls each tool's REST
/// route (`RESTRoute`). A sign-in to the MCP server (`/api/mcp`), on a
/// Junior without the REST API, sends each tool call as one JSON-RPC POST.
/// The client refreshes the access token before it expires and once more
/// after a 401; an actor, so two calls never spend the same single-use
/// refresh token.
public actor JuniorClient {
  public nonisolated let server: JuniorServer
  private let store: CredentialStore
  private let session: URLSession
  private let transport: HTTPTransport
  private let reportError: ErrorReporter?
  private let traceCall: CallTracer?
  private var credentials: OAuthCredentials?
  private var refreshing: Task<OAuthCredentials, Error>?
  private var nextID = 0
  /// The server version from the last response that sent one, such as
  /// `0.314.0`. Every MCP response carries it, so a deploy shows on the next
  /// call.
  public private(set) var serverVersion: String?

  public init(
    server: JuniorServer, store: CredentialStore, session: URLSession = .shared, transport: HTTPTransport? = nil,
    reportError: ErrorReporter? = nil, traceCall: CallTracer? = nil
  ) {
    self.server = server
    self.store = store
    self.session = session
    self.transport = transport ?? { request in try await session.data(for: request) }
    self.reportError = reportError
    self.traceCall = traceCall
    credentials = store.load().flatMap { $0.server == server ? $0 : nil }
  }

  public var isSignedIn: Bool { credentials != nil }

  /// The API of the sign-in, or nil when signed out.
  public var api: JuniorAPI? { credentials?.api }

  /// The demo answers only REST routes, also for a demo sign-in saved before
  /// it did.
  private var usesREST: Bool { credentials?.api == .rest || server.isDemo }

  public func signIn(_ credentials: OAuthCredentials) {
    self.credentials = credentials
    store.save(credentials)
  }

  public func signOut() {
    credentials = nil
    refreshing = nil
    store.save(nil)
  }

  /// End an MCP sign-in once its server serves the REST API, and return
  /// whether it ended. The next sign-in is for the REST API, before the server
  /// drops what the app used on MCP.
  public func endMCPSignInOnRESTServer() async -> Bool {
    guard let credentials, credentials.api == .mcp, !server.isDemo else { return false }
    let oauth = OAuthClient(server: server, clientID: credentials.clientID, session: session)
    guard await oauth.discoverAPI() == .rest, self.credentials?.accessToken == credentials.accessToken else {
      return false
    }
    Log.oauth.info("The server serves the REST API; signing in again")
    signOut()
    return true
  }

  /// Call one tool and decode its structured result.
  public func call<Result: Decodable & Sendable>(
    _ tool: Tool, _ arguments: [String: JSONValue] = [:], as type: Result.Type = Result.self
  ) async throws -> Result {
    let viaREST = usesREST
    let name = tool.rawValue
    return try await logged(name) { traceHeaders in
      if viaREST {
        let data: Data
        if tool == .getAutomation {
          data = try await restAutomationDetail(arguments, traceHeaders: traceHeaders)
        } else {
          data = try await rest(tool.restRoute, name: name, arguments, traceHeaders: traceHeaders)
        }
        return try decodeREST(Result.self, data, tool: name)
      }
      let data = try await rpc(
        "tools/call", ["name": .string(name), "arguments": .object(arguments)], traceHeaders: traceHeaders)
      let result = try decode(RPCEnvelope<ToolResult<Result>>.self, data, tool: name)
      if result.isError == true {
        let text = result.content?.compactMap(\.text).joined(separator: "\n")
        throw JuniorAPIError.tool(text?.isEmpty == false ? text! : "\(name) failed.")
      }
      guard let value = result.structuredContent else {
        throw JuniorAPIError.decoding("\(name) returned no structured result.")
      }
      return value
    }
  }

  /// The bytes of a profile photo that a tool result names by path. Only a
  /// path on this server that the sign-in's API serves gets the bearer token.
  public func photo(_ path: String) async throws -> Data {
    let base = server.baseURL
    let prefix = usesREST ? "/api/people/avatars/" : "/api/mcp/"
    guard let url = server.page(path), url.scheme == base.scheme, url.host() == base.host(), url.port == base.port,
      url.path().hasPrefix(prefix)
    else { throw JuniorAPIError.decoding("Not a photo path on this server.") }
    var token = try await accessToken()
    for attempt in 0..<2 {
      var request = URLRequest(url: url)
      request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
      let (data, response) = try await load(request)
      if response.statusCode == 401, attempt == 0 {
        token = try await refreshedToken(replacing: token)
        continue
      }
      guard (200..<300).contains(response.statusCode) else {
        throw JuniorAPIError.server(status: response.statusCode, message: nil)
      }
      return data
    }
    throw JuniorAPIError.server(status: 401, message: nil)
  }

  /// Upload one file for the message with `idempotencyKey`
  /// (`createAttachmentUpload`), then write its bytes. Returns the id that
  /// the message passes in `uploadIds`. The bytes go to signed storage, not
  /// to Junior, so that request has no access token.
  public func upload(_ file: AttachmentFile, threadId: String?, idempotencyKey: String) async throws -> String {
    var arguments: [String: JSONValue] = [
      "filename": .string(file.filename), "contentType": .string(file.contentType),
      "bytes": .number(Double(file.data.count)), "idempotencyKey": .string(idempotencyKey),
    ]
    if let threadId { arguments["threadId"] = .string(threadId) }
    let upload = try await call(.createAttachmentUpload, arguments, as: AttachmentUpload.self)
    try await logged("upload") { _ in
      var request = URLRequest(url: upload.target.url)
      request.httpMethod = upload.target.method
      request.httpBody = file.data
      for (name, value) in upload.target.headers { request.setValue(value, forHTTPHeaderField: name) }
      let (_, response) = try await load(request)
      guard (200..<300).contains(response.statusCode) else {
        throw JuniorAPIError.server(
          status: response.statusCode, message: "Could not upload \(file.filename). Try again.")
      }
    }
    return upload.uploadId
  }

  public struct ServerInfo: Decodable, Sendable {
    public var name: String
    public var version: String?
  }

  /// The server name and Junior version: from the version header of the
  /// signed-in user's REST read, or from MCP `initialize`.
  public func serverInfo() async throws -> ServerInfo {
    struct Initialized: Decodable, Sendable { var serverInfo: ServerInfo }
    let viaREST = usesREST
    let info = try await logged("initialize") { traceHeaders in
      if viaREST {
        let request = try Tool.getCurrentUser.restRoute.request(base: server.baseURL, arguments: [:])
        let (_, response) = try await authorized(request, name: "initialize", traceHeaders: traceHeaders)
        guard (200..<300).contains(response.statusCode) else {
          throw JuniorAPIError.server(status: response.statusCode, message: nil)
        }
        return ServerInfo(name: "junior", version: response.value(forHTTPHeaderField: "x-junior-version"))
      }
      let data = try await rpc(
        "initialize",
        [
          "protocolVersion": .string(Self.protocolVersion), "capabilities": .object([:]),
          "clientInfo": .object(["name": "junior-ios", "version": "0.1.0"]),
        ], traceHeaders: traceHeaders)
      return try decode(RPCEnvelope<Initialized>.self, data, tool: "initialize").serverInfo
    }
    Log.api.notice(
      "Connected to \(self.server.baseURL.absoluteString, privacy: .public): \(info.name, privacy: .public) \(info.version ?? "unknown", privacy: .public)"
    )
    return info
  }

  /// Run one call and log its outcome and duration. Every failure gets one
  /// error line, so a bug report needs only the copied logs. A failure that
  /// points to a bug also goes to `reportError`. `work` gets the headers that
  /// continue the call's trace on Junior.
  private func logged<Value: Sendable>(
    _ name: String, _ work: (_ traceHeaders: [String: String]) async throws -> Value
  ) async throws -> Value {
    let started = ContinuousClock.now
    func milliseconds() -> Int { Int(started.duration(to: .now) / .milliseconds(1)) }
    let trace = traceCall?(name)
    do {
      let value = try await work(trace?.headers ?? [:])
      trace?.finish(nil)
      Log.api.info("\(name, privacy: .public) ok in \(milliseconds(), privacy: .public)ms")
      return value
    } catch {
      trace?.finish(error)
      Log.api.error(
        "\(name, privacy: .public) failed in \(milliseconds(), privacy: .public)ms: \(String(describing: error), privacy: .public)"
      )
      // Offline, signed out, and tool refusals are expected; the UI shows them.
      if let error = error as? JuniorAPIError {
        switch error {
        case .decoding, .server: reportError?(error, name)
        case .signedOut, .signIn, .tool, .offline: break
        }
      }
      throw error
    }
  }

  static let protocolVersion = "2025-06-18"

  private func rpc(
    _ method: String, _ params: [String: JSONValue], traceHeaders: [String: String]
  ) async throws -> Data {
    nextID += 1
    let body = try JSONEncoder().encode(
      JSONValue.object([
        "jsonrpc": "2.0", "id": .number(Double(nextID)), "method": .string(method), "params": .object(params),
      ]))
    var request = URLRequest(url: server.mcpURL)
    request.httpMethod = "POST"
    request.httpBody = body
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("application/json, text/event-stream", forHTTPHeaderField: "Accept")
    request.setValue(Self.protocolVersion, forHTTPHeaderField: "MCP-Protocol-Version")
    let (data, response) = try await authorized(request, name: method, traceHeaders: traceHeaders)
    guard (200..<300).contains(response.statusCode) else {
      Log.api.error(
        "\(method, privacy: .public) got HTTP \(response.statusCode, privacy: .public): \(excerpt(data), privacy: .private)"
      )
      throw JuniorAPIError.server(status: response.statusCode, message: nil)
    }
    return data
  }

  /// Call one REST route. A refusal, such as an unknown Thread or a stale
  /// cursor, throws `.tool` with its message, as an MCP tool error does.
  private func rest(
    _ route: RESTRoute, name tool: String, _ arguments: [String: JSONValue], traceHeaders: [String: String]
  ) async throws -> Data {
    let request = try route.request(base: server.baseURL, arguments: arguments)
    let (data, response) = try await authorized(request, name: tool, traceHeaders: traceHeaders)
    guard (200..<300).contains(response.statusCode) else {
      struct Refusal: Decodable { var error: String }
      let message = try? JSONDecoder().decode(Refusal.self, from: data).error
      Log.api.error(
        "\(tool, privacy: .public) got HTTP \(response.statusCode, privacy: .public): \(excerpt(data), privacy: .private)"
      )
      if (400..<500).contains(response.statusCode) {
        throw JuniorAPIError.tool(message ?? "\(tool) failed (\(response.statusCode)).")
      }
      throw JuniorAPIError.server(status: response.statusCode, message: nil)
    }
    guard let key = route.resultKey else { return data }
    return Data("{\"\(key)\":".utf8) + data + Data("}".utf8)
  }

  /// The MCP `getAutomation` result from two REST reads: the Automation, and
  /// its newest runs.
  private func restAutomationDetail(
    _ arguments: [String: JSONValue], traceHeaders: [String: String]
  ) async throws -> Data {
    struct Executions: Decodable { var executions: [JSONValue] }
    let automation = try await rest(
      Tool.getAutomation.restRoute, name: "getAutomation", arguments, traceHeaders: traceHeaders)
    let page = try await rest(
      .automationExecutions, name: "listAutomationExecutions", arguments, traceHeaders: traceHeaders)
    let runs = try JSONDecoder().decode(Executions.self, from: page).executions.prefix(Self.recentRunLimit)
    let encodedRuns = try JSONEncoder().encode(Array(runs))
    return Data(#"{"automation":"#.utf8) + automation + Data(#","runs":"#.utf8) + encodedRuns + Data("}".utf8)
  }

  /// The runs that `getAutomation` lists, as MCP lists them.
  static let recentRunLimit = 10

  /// Send one request with the access token. After a 401 it refreshes the
  /// token and sends once more; a second 401 signs out. Takes the server
  /// version from the response.
  private func authorized(
    _ request: URLRequest, name: String, traceHeaders: [String: String]
  ) async throws -> (Data, HTTPURLResponse) {
    var token = try await accessToken()
    for attempt in 0..<2 {
      var request = request
      request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
      for (header, value) in traceHeaders { request.setValue(value, forHTTPHeaderField: header) }
      let (data, response) = try await load(request)
      if response.statusCode == 401 {
        Log.oauth.notice("\(name, privacy: .public) got 401 on attempt \(attempt + 1, privacy: .public)")
        guard attempt == 0 else { break }
        token = try await refreshedToken(replacing: token)
        continue
      }
      if let version = response.value(forHTTPHeaderField: "x-junior-version") { serverVersion = version }
      return (data, response)
    }
    Log.oauth.notice("Signed out: Junior rejected the refreshed token")
    signOut()
    throw JuniorAPIError.signedOut
  }

  private func accessToken() async throws -> String {
    guard let credentials else { throw JuniorAPIError.signedOut }
    if credentials.isFresh() { return credentials.accessToken }
    return try await refreshedToken(replacing: credentials.accessToken)
  }

  /// A new access token after `rejected` failed. When another call already
  /// refreshed, its token is used instead of spending the refresh token again.
  /// So are tokens that another process, such as the share extension, saved
  /// since: Junior revokes the sign-in when a spent refresh token comes back.
  private func refreshedToken(replacing rejected: String) async throws -> String {
    if let refreshing { return try await refreshing.value.accessToken }
    guard var current = credentials else { throw JuniorAPIError.signedOut }
    if let stored = store.load(), stored.server == server, stored != current {
      credentials = stored
      current = stored
    }
    if current.accessToken != rejected, current.isFresh() { return current.accessToken }
    let session = session
    let task = Task {
      try await OAuthClient(server: current.server, clientID: current.clientID, session: session).refresh(current)
    }
    refreshing = task
    defer { refreshing = nil }
    do {
      let renewed = try await task.value
      // A sign-out while the refresh ran wins.
      guard credentials != nil else { throw JuniorAPIError.signedOut }
      credentials = renewed
      store.save(renewed)
      Log.oauth.notice("Refreshed the access token")
      return renewed.accessToken
    } catch JuniorAPIError.signedOut {
      Log.oauth.notice("Signed out: Junior no longer accepts the refresh token")
      signOut()
      throw JuniorAPIError.signedOut
    }
  }

  private func decode<Result: Decodable>(_ type: RPCEnvelope<Result>.Type, _ data: Data, tool: String) throws -> Result
  {
    let envelope: RPCEnvelope<Result>
    do {
      envelope = try JSONDecoder.junior.decode(type, from: data)
    } catch let error as DecodingError {
      // The body holds thread text, so only an attached debugger sees it.
      Log.api.debug("\(tool, privacy: .public) body: \(excerpt(data), privacy: .private)")
      throw JuniorAPIError.decoding("\(tool): \(describe(error))")
    }
    if let error = envelope.error { throw JuniorAPIError.server(status: 200, message: error.message) }
    guard let result = envelope.result else { throw JuniorAPIError.decoding("\(tool) returned nothing.") }
    return result
  }

  private func decodeREST<Result: Decodable>(_ type: Result.Type, _ data: Data, tool: String) throws -> Result {
    let decoder = JSONDecoder.junior
    decoder.userInfo[.juniorBaseURL] = server.baseURL
    do {
      return try decoder.decode(type, from: data)
    } catch let error as DecodingError {
      Log.api.error("\(tool, privacy: .public) body: \(excerpt(data), privacy: .private)")
      throw JuniorAPIError.decoding("\(tool): \(describe(error))")
    }
  }

  private func load(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    do {
      let (data, response) = try await transport(request)
      return (data, response as! HTTPURLResponse)
    } catch {
      throw JuniorAPIError.offline(error.localizedDescription)
    }
  }
}

/// The start of a response body, for logs.
private func excerpt(_ data: Data) -> String {
  String(decoding: data.prefix(4096), as: UTF8.self)
}
