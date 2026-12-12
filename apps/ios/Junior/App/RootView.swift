import JuniorAutomations
import JuniorComponents
import JuniorConversations
import JuniorInbox
import JuniorSettings
import JuniorState
import Sentry
import SwiftUI

/// One window: the current place under one navigation stack, with the
/// drawer over it. With regular width and room for both columns (an iPad),
/// the place's list and the open item show side by side.
struct RootView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.horizontalSizeClass) private var sizeClass
  @State private var window: WindowModel
  @State private var inbox = InboxModel()
  @State private var dictationHandoff = DictationHandoff()
  /// How open the drawer is while a finger drags it, from 0 to 1.
  @State private var drawerDrag: CGFloat?
  /// The corners of the screen, for the stack as it falls back and the drawer.
  @State private var screenCorners = ScreenCorners()

  init(app: AppModel) {
    _window = State(initialValue: WindowModel(app: app))
  }

  var body: some View {
    @Bindable var window = window
    Group {
      if !app.signedIn {
        ConnectScreen()
      } else {
        // Half-screen Split View and Stage Manager windows can be regular
        // but too narrow for the list beside the open item.
        GeometryReader {
          if sizeClass == .regular && ($0.size.width >= splitMinWidth || $0.bookFold != nil) {
            splitShell
          } else {
            phoneShell(safeArea: $0.safeAreaInsets)
          }
        }
      }
    }
    .background(Tokens.bg.ignoresSafeArea())
    .background(ScreenCornerReader { screenCorners = $0 })
    .simultaneousGesture(TapGesture().onEnded { app.noteInput() })
    .sheet(isPresented: $window.changelogOpen) { ChangelogSheet { window.changelogOpen = false } }
    .fullScreenCover(isPresented: $window.dictating) { DictationSheet() }
    .sheet(isPresented: $window.voiceOnboarding, onDismiss: openDictationIfRequested) { VoiceOnboarding() }
    .alert("The demo has no web dashboard", isPresented: $window.demoWebNotice) {
      Button("OK", role: .cancel) {}
    } message: {
      Text("In your workspace, this opens in the \(app.agentName) dashboard.")
    }
    .onChange(of: app.signedIn) { _, signedIn in
      if !signedIn { window.reset() }
    }
    .onChange(of: app.signedIn, initial: true) {
      if app.signedIn, !app.dictationRequested, VoiceOnboarding.shouldOpen() { window.voiceOnboarding = true }
    }
    .onChange(of: app.dictationRequested, initial: true) { openDictationIfRequested() }
    .environment(window)
    .environment(inbox)
    .environment(dictationHandoff)
  }

  /// Open the dictation sheet that Ask Junior asked for. It waits while the
  /// onboarding is open: one view shows one sheet at a time. Read the live
  /// value, because another window may have taken the request.
  private func openDictationIfRequested() {
    guard app.dictationRequested, !window.voiceOnboarding else { return }
    app.dictationRequested = false
    window.dictating = true
  }

  /// The place's list beside the open item, with the drawer as a side
  /// panel over both. A swipe from the leading edge, over the list, opens it.
  private var splitShell: some View {
    ZStack {
      SplitShell { placeRoot }
        .tint(Tokens.accent)
        .background(
          DrawerEdgeSwipe(edge: .leading, width: splitDrawerWidth, changed: dragDrawer, ended: settleDrawer)
            .frame(width: 0, height: 0))

      if window.drawerOpen {
        Tokens.overlay.ignoresSafeArea()
          .opacity(drawerDepth)
          .onTapGesture { withAnimation(.snappy(duration: 0.25)) { window.drawerOpen = false } }
          .transition(.opacity)
          .zIndex(1)
        Drawer(split: true)
          .frame(maxWidth: splitDrawerWidth)
          .offset(x: drawerDrag.map { -(1 - $0) * splitDrawerWidth } ?? 0)
          .frame(maxWidth: .infinity, alignment: .leading)
          .transition(.move(edge: .leading))
          .zIndex(2)
      }
    }
  }

  private let splitDrawerWidth: CGFloat = 360

  /// One stack, with the drawer over the whole screen. Both fill the screen,
  /// so they round at its corners, and take the safe areas back inside.
  /// A reader past the safe areas reports none, so `safeArea` comes from one
  /// inside them. Its bottom is the keyboard's while the keyboard shows, so
  /// the shell ignores the keyboard too, or the screens would rise twice.
  private func phoneShell(safeArea: EdgeInsets) -> some View {
    GeometryReader { phoneShell(width: $0.size.width, safeArea: safeArea) }
      .ignoresSafeArea()
  }

  private func phoneShell(width: CGFloat, safeArea: EdgeInsets) -> some View {
    @Bindable var window = window
    return ZStack {
      // The stack falls back behind the drawer as the drawer opens. UIKit works
      // out the stack's safe areas from its frame on screen, which shrinks as
      // it falls back, so each screen keeps the screen's.
      NavigationStack(path: $window.path) {
        placeRoot
          .safeAreaPadding(safeArea)
          .ignoresSafeArea()
          .background(SwipeBackEnabler().frame(width: 0, height: 0))
          .background(
            StackFallback(depth: drawerDepth, corners: screenCorners).frame(width: 0, height: 0))
          .background(
            DrawerEdgeSwipe(edge: .leading, changed: dragDrawer, ended: settleDrawer)
              .frame(width: 0, height: 0))
          .navigationDestination(for: Route.self) {
            RouteScreen(route: $0).safeAreaPadding(safeArea).ignoresSafeArea()
          }
      }
      .tint(Tokens.accent)
      .background(.black)

      if window.drawerOpen {
        Drawer(safeArea: safeArea)
          .clipShape(screenCorners)
          .offset(x: drawerDrag.map { -(1 - $0) * width } ?? 0)
          .background(
            DrawerEdgeSwipe(edge: .trailing, changed: { dragDrawer(1 - $0) }, ended: { settleDrawer(!$0) })
              .frame(width: 0, height: 0))
          .transition(.move(edge: .leading))
          .zIndex(2)
      }
    }
    // The swipe back and the drawer swipes start at the side edges. On iPhone
    // Duo's inner display, the system takes a swipe there first.
    .defersSystemGestures(on: .horizontal)
  }

  /// How open the drawer is, from 0 to 1, during a drag or the open and
  /// close animations.
  private var drawerDepth: CGFloat { drawerDrag ?? (window.drawerOpen ? 1 : 0) }

  private func dragDrawer(_ open: CGFloat) {
    // In one update, so the drawer never shows fully open for a frame.
    var instant = Transaction()
    instant.disablesAnimations = true
    withTransaction(instant) {
      drawerDrag = open
      window.drawerOpen = true
    }
  }

  /// Finish a drag: slide the drawer the rest of the way open or closed.
  private func settleDrawer(_ open: Bool) {
    withAnimation(.snappy(duration: 0.25)) {
      drawerDrag = open ? 1 : 0
    } completion: {
      var instant = Transaction()
      instant.disablesAnimations = true
      withTransaction(instant) {
        if !open { window.drawerOpen = false }
        drawerDrag = nil
      }
    }
  }

  @ViewBuilder private var placeRoot: some View {
    switch window.place {
    case .conversations: HomeScreen().sentryTrace("Home")
    case .inbox: InboxScreen().sentryTrace("Inbox")
    case .automations: AutomationsScreen().sentryTrace("Automations")
    }
  }
}

