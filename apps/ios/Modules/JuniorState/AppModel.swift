import JuniorKit
import Observation
import SwiftUI

/// App-wide state, shared by every window: the server and its sign-in, the
/// Inbox count, and the refresh tick that tells screens to reload. The app
/// uses Junior's REST API, or its MCP server on a Junior without the REST
/// API.
@MainActor
@Observable
public final class AppModel {
  /// The app's OAuth client ID. Junior knows this client (`JUNIOR_IOS_CLIENT`
  /// in `packages/junior/src/api/oauth/client-metadata.ts`).
  static let oauthClientID = "https://junior.sentry.dev/clients/ios"

  public private(set) var server: JuniorServer
  private(set) var client: JuniorClient
  public private(set) var signedIn: Bool
  public var theme: ThemeChoice {
    didSet { UserDefaults.standard.set(theme.rawValue, forKey: "theme") }
  }
  /// How many seconds without new words before dictation sends by itself.
  public var sendCountdown: Int {
    didSet { UserDefaults.standard.set(sendCountdown, forKey: "sendCountdown") }
  }
  /// Ask Junior starts with dictation locked on through sends.
  public var locksAskJuniorDictation: Bool {
    didSet { UserDefaults.standard.set(locksAskJuniorDictation, forKey: "locksAskJuniorDictation") }
  }
  /// Dictation sends the words heard when the countdown ends.
  public var sendsAfterCountdown: Bool {
    didSet { UserDefaults.standard.set(sendsAfterCountdown, forKey: "sendsAfterCountdown") }
  }

  /// The server's version, such as `0.314.0`, and when the app last read it:
  /// from `initialize` at launch, then from each tool call's response, so a
  /// new release shows without a relaunch.
  public var serverVersion: String?
  public var serverVersionCheckedAt: Date?
  /// Nil until the shell loads, or when the server has no `getCurrentUser`.
  public private(set) var currentUser: CurrentUser?
  public var inboxCount = 0
  /// More items wait on the viewer than the one page that `inboxCount` read.
  public var inboxCountCapped = false
  public var shellError: JuniorAPIError?

  /// The app is in front; refreshes stop otherwise.
  public var isActive = true
  /// The Ask Junior App Intent, or `LaunchArgument.askJunior`, asks for a
  /// Conversation by voice. The first window that sees it clears it and shows
  /// the dictation sheet.
  public var dictationRequested = LaunchArgument.askJunior.isOn
  /// Badges the drawer's Changelog after an install or update, until the person opens it.
  public var changelogBadge = false

  /// Bumps when lists should reload: on the refresh tick and after a write.
  public private(set) var conversationsVersion = 0
  public private(set) var inboxItemsVersion = 0
  /// The latest title that a rename from a list saved. `savedTitleVersion`
  /// bumps with each one, so the open Conversation shows it at once.
  public private(set) var savedTitle: SavedTitle?
  public private(set) var savedTitleVersion = 0

  /// A pinned "now" for deterministic screenshots (`JUNIOR_FIXED_NOW`).
  /// Debug builds change it from the debug menu.
  public var fixedNow: Date?
  public let agentName = "Junior"

  private let store = KeychainCredentialStore()
  private let reportError: ErrorReporter?
  private let traceCall: CallTracer?
  /// Profile photos by path. A path names one photo version.
  @ObservationIgnored private var photos: [String: UIImage] = [:]
  private var photoCache: PhotoCache { PhotoCache(server: server) }
  private var ticking: Task<Void, Never>?
  private var lastInput = Date()

  public init(launch: LaunchOptions = .current, reportError: ErrorReporter? = nil, traceCall: CallTracer? = nil) {
    let defaults = UserDefaults.standard
    let savedURL = LaunchEnvironment.rememberedServer.urlValue
    let server = JuniorServer(baseURL: launch.server ?? savedURL ?? JuniorServer.production.baseURL)
    #if DEBUG
      // Screenshots and UI tests start signed in to the mock server, or
      // signed out to run the sign-in flow.
      if launch.signOut { store.save(nil) }
      if let token = launch.accessToken {
        store.save(
          OAuthCredentials(
            server: server, clientID: Self.oauthClientID, tokenEndpoint: server.page("/api/mcp/oauth/token")!,
            accessToken: token, refreshToken: nil, expiresAt: .distantFuture, scope: nil))
      }
    #endif
    self.server = server
    self.reportError = reportError
    self.traceCall = traceCall
    self.client = Self.client(for: server, store: store, reportError: reportError, traceCall: traceCall)
    self.signedIn = store.load()?.server == server
    self.theme = launch.theme ?? ThemeChoice(rawValue: defaults.string(forKey: "theme") ?? "") ?? .system
    self.sendCountdown = defaults.object(forKey: "sendCountdown") as? Int ?? 3
    self.sendsAfterCountdown = defaults.bool(forKey: "sendsAfterCountdown")
    self.locksAskJuniorDictation = defaults.bool(forKey: "locksAskJuniorDictation")
    self.fixedNow = launch.fixedNow
    self.changelogBadge = BundledChangelog.hasUnseen()
  }

  public var clock: DisplayClock {
    DisplayClock(now: fixedNow ?? Date())
  }

  /// Call one tool. A call that finds the sign-in gone shows Sign in.
  public func call<Result: Decodable & Sendable>(
    _ tool: String, _ arguments: [String: JSONValue] = [:], as type: Result.Type = Result.self
  ) async throws -> Result {
    do {
      let result = try await client.call(tool, arguments, as: type)
      await noteServerVersion()
      return result
    } catch JuniorAPIError.signedOut {
      signedIn = false
      throw JuniorAPIError.signedOut
    }
  }

  /// The profile photo at a path from a tool result, or nil when it does not
  /// load, such as in the demo.
  public func photo(_ path: String) async -> UIImage? {
    if let photo = photos[path] { return photo }
    let cache = photoCache
    if let data = cache.read(path), let photo = UIImage(data: data) {
      photos[path] = photo
      return photo
    }
    guard let data = try? await client.photo(path), let photo = UIImage(data: data) else { return nil }
    try? cache.write(data, for: path)
    photos[path] = photo
    return photo
  }

  /// Upload the files of one message, in order. Returns their ids for
  /// `uploadIds`. `conversationId` is nil for the first message of a new
  /// Conversation.
  public func upload(
    _ files: [AttachmentFile], conversationId: String?, idempotencyKey: String
  ) async throws -> [String] {
    var ids: [String] = []
    do {
      for file in files {
        ids.append(try await client.upload(file, conversationId: conversationId, idempotencyKey: idempotencyKey))
      }
    } catch JuniorAPIError.signedOut {
      signedIn = false
      throw JuniorAPIError.signedOut
    }
    return ids
  }

  /// Start a Conversation with its first message (`createThread`),
  /// after the upload of its `files`.
  public func startConversation(
    _ message: String, files: [AttachmentFile] = [], visibility: ConversationVisibility, idempotencyKey: UUID
  ) async throws -> AcceptedMessage {
    let accepted: AcceptedMessage
    do {
      accepted = try await client.startConversation(
        message, files: files, visibility: visibility, idempotencyKey: idempotencyKey)
    } catch JuniorAPIError.signedOut {
      signedIn = false
      throw JuniorAPIError.signedOut
    }
    await noteServerVersion()
    didWrite()
    return accepted
  }

  /// Sign in to `baseURL` in the system browser sheet, then load the shell.
  public func signIn(to baseURL: URL) async throws {
    let server = JuniorServer(baseURL: baseURL)
    let oauth = OAuthClient(server: server, clientID: Self.oauthClientID)
    let credentials = try await BrowserSignIn().run(oauth)
    await connect(server, credentials)
  }

  /// Sign in to the built-in demo: mock data on this device, for people with
  /// no Junior to sign in to, such as App Review.
  public func startDemo() async {
    let server = JuniorServer.demo
    await connect(
      server,
      OAuthCredentials(
        server: server, clientID: Self.oauthClientID, tokenEndpoint: server.page("/api/mcp/oauth/token")!,
        accessToken: "demo", refreshToken: nil, expiresAt: .distantFuture, scope: nil))
  }

  private func connect(_ server: JuniorServer, _ credentials: OAuthCredentials) async {
    LaunchEnvironment.rememberedServer.value = server.baseURL.absoluteString
    try? photoCache.clear()
    self.server = server
    client = Self.client(for: server, store: store, reportError: reportError, traceCall: traceCall)
    photos = [:]
    await client.signIn(credentials)
    signedIn = true
    didWrite()
    await refreshShell()
  }

  /// The demo answers in process and starts from fresh mock data.
  private static func client(
    for server: JuniorServer, store: CredentialStore, reportError: ErrorReporter?, traceCall: CallTracer?
  ) -> JuniorClient {
    let transport: HTTPTransport? = server.isDemo ? DemoServer().transport : nil
    return JuniorClient(
      server: server, store: store, transport: transport, reportError: reportError, traceCall: traceCall)
  }

  public func signOut() {
    let client = client
    Task { await client.signOut() }
    try? photoCache.clear()
    photos = [:]
    signedIn = false
    inboxCount = 0
    inboxCountCapped = false
    serverVersion = nil
    serverVersionCheckedAt = nil
    currentUser = nil
  }

  public func refreshShell() async {
    guard signedIn else { return }
    if await client.endMCPSignInOnRESTServer() {
      signedIn = false
      return
    }
    do {
      serverVersion = try await client.serverInfo().version
      serverVersionCheckedAt = clock.now
      shellError = nil
    } catch JuniorAPIError.signedOut {
      signedIn = false
    } catch let error as JuniorAPIError {
      shellError = error
    } catch {}
    currentUser = try? await call("getCurrentUser", as: CurrentUser.self)
    await refreshInboxCount()
  }

  /// Take the version that the last response sent, so a deploy shows
  /// without another request.
  private func noteServerVersion() async {
    guard let version = await client.serverVersion else { return }
    serverVersion = version
    serverVersionCheckedAt = clock.now
  }

  /// Open Inbox items that wait on the viewer, as the dashboard badge counts.
  /// The REST API counts them. On MCP, `for: viewer` hides snoozed rows and
  /// `waiting` lists these items first, so the count follows the cursor only
  /// while a page ends inside them. It stops after `badgePages` pages and
  /// shows "+".
  func refreshInboxCount() async {
    if await client.api == .rest {
      struct Count: Decodable, Sendable { var needsViewer: Int }
      guard let count = try? await call("countInboxItems", as: Count.self) else { return }
      inboxCount = count.needsViewer
      inboxCountCapped = false
      return
    }
    var count = 0
    var cursor: String?
    for _ in 0..<Self.badgePages {
      var arguments: [String: JSONValue] = ["limit": 100, "sort": "waiting", "for": "viewer"]
      if let cursor { arguments["cursor"] = .string(cursor) }
      guard let list = try? await call("searchInboxItems", arguments, as: InboxItemList.self) else { return }
      count += list.items.filter(\.needsViewer).count
      cursor = list.items.last?.needsViewer == true ? list.nextCursor : nil
      if cursor == nil { break }
    }
    inboxCount = count
    inboxCountCapped = cursor != nil
  }

  private static let badgePages = 5

  /// Reload lists every 15s (60s after 5 minutes without input) while the
  /// app is in front. The public API has no change feed to poll.
  public func startTicking() {
    ticking?.cancel()
    ticking = Task { [weak self] in
      while !Task.isCancelled {
        let idle = Date().timeIntervalSince(self?.lastInput ?? Date()) > 300
        try? await Task.sleep(for: .seconds(idle ? 60 : 15))
        guard let self, !Task.isCancelled, self.signedIn else { continue }
        self.conversationsVersion += 1
        self.inboxItemsVersion += 1
        await self.refreshInboxCount()
      }
    }
  }

  public func stopTicking() {
    ticking?.cancel()
    ticking = nil
  }

  public func noteInput() {
    lastInput = Date()
  }

  /// Tell the open Conversation about a title that a list saved.
  public func didRename(_ saved: SavedTitle) {
    savedTitle = saved
    savedTitleVersion += 1
  }

  /// Tell screens that data changed after a local write.
  public func didWrite() {
    conversationsVersion += 1
    inboxItemsVersion += 1
  }
}
