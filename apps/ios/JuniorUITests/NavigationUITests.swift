import XCTest

/// Journeys through the app against the mock MCP server
/// (`scripts/mock-server.mjs`). Run one suite at a time with
/// `scripts/sim.sh ui-test NavigationUITests`.
@MainActor
final class NavigationUITests: XCTestCase {
  enum Auth { case token, signedOut, kept }

  private let server = UITestEnvironment.server.value ?? "http://127.0.0.1:4317"

  // Undo writes (`scripts/mock-server.mjs`) before each journey, and after
  // it for the screenshots that CI takes next against the same server.
  override func setUp() async throws { try await resetServer() }

  override func tearDown() async throws { try await resetServer() }

  private func resetServer() async throws {
    var request = URLRequest(url: URL(string: "\(server)/__reset")!)
    request.httpMethod = "POST"
    _ = try await URLSession.shared.data(for: request)
  }

  private func launch(open path: String = "/", auth: Auth = .token, onboarding: Bool = false) -> XCUIApplication {
    let app = XCUIApplication.junior()
    if onboarding { app.launchArguments.removeAll { $0 == LaunchArgument.skipOnboarding.flag } }
    app.launchEnvironment = [
      LaunchEnvironment.server.rawValue: server, LaunchEnvironment.fixedNow.rawValue: "2026-08-07T12:00:00Z",
      LaunchEnvironment.open.rawValue: path, LaunchEnvironment.theme.rawValue: "dark",
    ]
    switch auth {
    case .token: app.launchEnvironment[LaunchEnvironment.accessToken.rawValue] = "mock-access-token"
    case .signedOut: app.launchArguments += [LaunchArgument.signOut.flag, LaunchArgument.signInWithoutSheet.flag]
    case .kept: break
    }
    app.launch()
    return app
  }

  private func card(_ app: XCUIApplication, _ title: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
  }

  /// The OAuth flow without the browser sheet: the mock's consent, the
  /// `junior-ios` redirect, the token exchange, and a Keychain that survives a
  /// relaunch. The drawer shows the changelog, and Sign out returns to Sign in.
  func testSignInAndOut() {
    var app = launch(auth: .signedOut)
    let signIn = app.buttons["sign-in"]
    XCTAssertTrue(signIn.waitForExistence(timeout: 10))
    signIn.tap()
    XCTAssertTrue(card(app, "Investigate checkout latency").waitForExistence(timeout: 30))
    app.terminate()

    app = launch(open: "/settings?drawer=1", auth: .kept)
    // The iOS entries of the bundled root CHANGELOG.md open from the drawer.
    let showChangelog = app.buttons["show-changelog"]
    XCTAssertTrue(showChangelog.waitForExistence(timeout: 10))
    showChangelog.tap()
    XCTAssertTrue(app.staticTexts["0.311.0"].waitForExistence(timeout: 10))
    app.buttons["Close Changelog"].tap()
    XCTAssertTrue(app.staticTexts["0.311.0"].waitForNonExistence(timeout: 10))
    app.buttons["Close navigation"].tap()
    let signOut = app.buttons["sign-out"]
    XCTAssertTrue(signOut.waitForExistence(timeout: 10))
    signOut.tap()
    XCTAssertTrue(app.buttons["sign-in"].waitForExistence(timeout: 10))
  }

  /// A new install opens the dictation onboarding once. Not now closes it,
  /// and the next launch does not open it again.
  func testVoiceOnboardingOpensOnce() {
    var app = launch(onboarding: true)
    let skip = app.buttons["voice-onboarding-skip"]
    XCTAssertTrue(skip.waitForExistence(timeout: 10))
    skip.tap()
    XCTAssertTrue(skip.waitForNonExistence(timeout: 10))
    app.terminate()

    app = launch(onboarding: true)
    XCTAssertTrue(card(app, "Investigate checkout latency").waitForExistence(timeout: 10))
    XCTAssertFalse(app.buttons["voice-onboarding-skip"].exists)
  }

  /// Sign in suggests Sentry's Junior until the app has signed in to another
  /// server. `rememberedServer` stands in for the server that the app remembers.
  func testSignInSuggestsProduction() {
    let production = "https://junior-prod.sentry.dev"
    for (saved, shown) in [("", production), ("https://demo.junior.invalid", production), (server, server)] {
      let app = XCUIApplication.junior()
      app.launchEnvironment = [
        LaunchEnvironment.rememberedServer.rawValue: saved, LaunchEnvironment.theme.rawValue: "dark",
      ]
      app.launchArguments += [LaunchArgument.signOut.flag]
      app.launch()
      let field = app.textFields["Dashboard URL"]
      XCTAssertTrue(field.waitForExistence(timeout: 10))
      XCTAssertEqual(field.value as? String, shown, "remembered: \(saved)")
      app.terminate()
    }
  }

  /// The built-in demo answers without the mock server: a reply to a sent
  /// message, and a notice instead of the dashboard it does not have.
  func testTryDemo() {
    let app = launch(auth: .signedOut)
    let tryDemo = app.buttons["try-demo"]
    XCTAssertTrue(tryDemo.waitForExistence(timeout: 10))
    tryDemo.tap()
    let field = app.descendants(matching: .any).matching(
      NSPredicate(
        format: "label == 'Message Junior…' AND (elementType == %d OR elementType == %d)",
        XCUIElement.ElementType.textView.rawValue, XCUIElement.ElementType.textField.rawValue)
    ).firstMatch
    XCTAssertTrue(field.waitForExistence(timeout: 10))
    field.tap()
    field.typeText("Summarize this week's deploys")
    app.buttons["Send"].tap()
    let reply = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'This is the demo'")).firstMatch
    XCTAssertTrue(reply.waitForExistence(timeout: 20))

    app.buttons["Conversation menu"].tap()
    app.buttons["Open on the web"].tap()
    XCTAssertTrue(app.alerts["The demo has no web dashboard"].waitForExistence(timeout: 10))
  }

  func testHomeOpensConversation() {
    let app = launch()
    let row = card(app, "Investigate checkout latency")
    XCTAssertTrue(row.waitForExistence(timeout: 10))
    row.tap()
    XCTAssertTrue(app.buttons["Conversation menu"].waitForExistence(timeout: 10))
    XCTAssertTrue(app.staticTexts["Junior is working…"].waitForExistence(timeout: 10))

    // Back returns to the list: the header's, or the system's (`BackButton`)
    // in the vertical bar of iPhone Duo.
    let back = app.buttons.matching(NSPredicate(format: "label == 'Back' OR identifier == 'BackButton'")).firstMatch
    XCTAssertTrue(back.isHittable, "Back at \(back.frame) in \(app.windows.firstMatch.frame) is not hittable")
    back.tap()
    if !app.buttons["Conversation menu"].waitForNonExistence(timeout: 10) {
      // Where every element sits, to find what took the tap.
      print(app.debugDescription)
      XCTFail("Back at \(back.frame) did not leave the Conversation")
    }
    XCTAssertTrue(row.waitForExistence(timeout: 10))
  }

  /// Open a Conversation and return its composer field, focused.
  private func openComposer(_ app: XCUIApplication) -> XCUIElement {
    let row = card(app, "Investigate checkout latency")
    XCTAssertTrue(row.waitForExistence(timeout: 10))
    row.tap()
    XCTAssertTrue(app.buttons["Conversation menu"].waitForExistence(timeout: 10))
    // The Conversation's composer, not the home one under it.
    let fields = app.descendants(matching: .any).matching(
      NSPredicate(
        format: "label == 'Message Junior…' AND (elementType == %d OR elementType == %d)",
        XCUIElement.ElementType.textView.rawValue, XCUIElement.ElementType.textField.rawValue))
    XCTAssertTrue(fields.firstMatch.waitForExistence(timeout: 10))
    let field = fields.element(boundBy: fields.count - 1)
    field.tap()
    return field
  }

  private func message(_ app: XCUIApplication, containing text: String) -> XCUIElement {
    app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
  }

  func testLinksEventsToTheWeb() {
    let app = launch(open: "/conversations/internal%3Awatch-event-qa")
    XCTAssertTrue(app.buttons["View 1 event on the web"].waitForExistence(timeout: 10))
    XCTAssertFalse(message(app, containing: "Maintain pull requests that you create").exists)
  }

  func testSendMessage() {
    let app = launch()
    let field = openComposer(app)
    field.typeText("Check the EU region too")
    // The Conversation's Send, not the home one under it.
    let sends = app.buttons.matching(identifier: "composer-send")
    sends.element(boundBy: sends.count - 1).tap()
    XCTAssertTrue(message(app, containing: "Check the EU region too").waitForExistence(timeout: 10))
  }

  /// The expanded composer keeps the draft and sends it.
  func testExpandedComposerSends() {
    let app = launch()
    let field = openComposer(app)
    field.typeText("Check the EU region too")
    let expands = app.buttons.matching(identifier: "composer-expand")
    expands.element(boundBy: expands.count - 1).tap()
    let collapse = app.buttons["composer-collapse"]
    XCTAssertTrue(collapse.waitForExistence(timeout: 10))
    // The expanded composer's Send, over the docked ones.
    let sends = app.buttons.matching(identifier: "composer-send")
    sends.element(boundBy: sends.count - 1).tap()
    XCTAssertTrue(message(app, containing: "Check the EU region too").waitForExistence(timeout: 10))
    XCTAssertFalse(collapse.exists)
  }

  /// The software keyboard's Return key adds a line; only the send button sends.
  func testKeyboardReturnAddsLine() {
    let app = launch()
    let field = openComposer(app)
    field.typeText("Check the EU region too")
    let returnKey = app.keyboards.buttons.matching(NSPredicate(format: "label ==[c] 'return'")).firstMatch
    XCTAssertTrue(returnKey.waitForExistence(timeout: 10))
    returnKey.tap()
    field.typeText("and US")
    XCTAssertEqual(field.value as? String, "Check the EU region too\nand US")
  }

  /// Rename from the Conversation menu; the header shows the saved title.
  func testRenameConversation() {
    let app = launch()
    let row = card(app, "Investigate checkout latency")
    XCTAssertTrue(row.waitForExistence(timeout: 10))
    row.tap()
    let menu = app.buttons["Conversation menu"]
    XCTAssertTrue(menu.waitForExistence(timeout: 10))
    menu.tap()
    app.buttons["Rename"].tap()
    let alert = app.alerts["Rename conversation"]
    let field = alert.textFields.firstMatch
    XCTAssertTrue(field.waitForExistence(timeout: 10))
    // The field opens focused, with the current title and the cursor at its end.
    let current = (field.value as? String) ?? ""
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count))
    field.typeText("Checkout latency fix")
    alert.buttons["Save"].tap()
    XCTAssertTrue(app.staticTexts["Checkout latency fix"].waitForExistence(timeout: 10))
  }

  func testDrawerNavigatesToInbox() {
    let app = launch()
    app.buttons["Open navigation"].tap()
    let inbox = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Inbox'")).firstMatch
    XCTAssertTrue(inbox.waitForExistence(timeout: 10))
    inbox.tap()
    let row = app.buttons.matching(identifier: "inbox-row").firstMatch
    XCTAssertTrue(row.waitForExistence(timeout: 10))
    row.tap()
    XCTAssertTrue(app.buttons["answer-on-web"].waitForExistence(timeout: 10))
    app.buttons["Back"].tap()
    XCTAssertTrue(row.waitForExistence(timeout: 10))
  }

  func testDrawerLogsOut() {
    let app = launch()
    app.buttons["Open navigation"].tap()
    let logOut = app.buttons["Log out"]
    XCTAssertTrue(logOut.waitForExistence(timeout: 10))
    logOut.tap()
    XCTAssertTrue(app.buttons["sign-in"].waitForExistence(timeout: 10))
  }

  func testAutomationShowsRuns() {
    let app = launch(open: "/automations")
    let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Listening' OR label CONTAINS 'Next'"))
      .firstMatch
    XCTAssertTrue(row.waitForExistence(timeout: 10))
    row.tap()
    XCTAssertTrue(app.staticTexts["Recent runs"].waitForExistence(timeout: 10))
    app.buttons["Back"].tap()
    XCTAssertTrue(row.waitForExistence(timeout: 10))
  }
}
