import JuniorAutomations
import JuniorComponents
import JuniorThreads
import JuniorInbox
import JuniorKit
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
  /// How open Settings is while a finger drags it down, from 0 to 1.
  @State private var settingsDrag: CGFloat?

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
      openDictationIfRequested()
    }
    .onChange(of: app.dictationRequested, initial: true) { openDictationIfRequested() }
    // Drop the focus as the drawer starts to open, so the keyboard does not
    // stay up over it.
    .onChange(of: window.drawerOpen) { _, open in
      guard open else { return }
      UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }
    .onChange(of: app.requestedDashboardPath, initial: true) { _, path in
      guard let path else { return }
      app.requestedDashboardPath = nil
      window.open(dashboardPath: path)
    }
    // Links from the widgets (AppLink), and universal links to the dashboard
    // (Junior.entitlements).
    .onOpenURL { url in
      if let path = AppLink.dashboardPath(url) {
        window.open(dashboardPath: path)
      } else if url.scheme == "https" {
        window.open(webpageURL: url)
      }
    }
    .environment(window)
    .environment(inbox)
    .environment(dictationHandoff)
  }

  /// Open the dictation sheet that Ask Junior asked for. It waits for sign-in,
  /// and while the onboarding is open. Read the live value, because another
  /// window may have taken the request.
  private func openDictationIfRequested() {
    guard app.dictationRequested, app.signedIn, !window.voiceOnboarding else { return }
    app.dictationRequested = false
    // On iPad Settings is a sheet, which would cover the card.
    window.settingsOpen = false
    window.dictating = true
  }

  /// The place's list beside the open item, with the drawer as a side
  /// panel over both. A swipe from the leading edge, over the list, opens it.
  private var splitShell: some View {
    @Bindable var window = window
    return ZStack {
      SplitShell { placeRoot }
        .tint(Tokens.accent)
        .accessibilityHidden(window.dictating)
        .background(
          DrawerEdgeSwipe(
            edge: .leading, enabled: !window.drawerOpen && !window.dictating, width: splitDrawerWidth,
            changed: dragDrawer, ended: settleDrawer)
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
          .accessibilityHidden(window.dictating)
          .transition(.move(edge: .leading))
          .zIndex(2)
      }

      dictationLayer.zIndex(3)
    }
    .sheet(isPresented: $window.settingsOpen) {
      SettingsScreen { window.settingsOpen = false }.sentryTrace("Settings")
    }
  }

  private let splitDrawerWidth: CGFloat = 360

  /// One stack, with the drawer over the whole screen. Both fill the screen,
  /// so they round at its corners, and take the safe areas back inside.
  /// A reader past the safe areas reports none, so `safeArea` comes from one
  /// inside them. Its bottom is the keyboard's while the keyboard shows, so
  /// the shell ignores the keyboard too, or the screens would rise twice.
  private func phoneShell(safeArea: EdgeInsets) -> some View {
    GeometryReader { phoneShell(size: $0.size, safeArea: safeArea) }
      .ignoresSafeArea()
  }

  private func phoneShell(size: CGSize, safeArea: EdgeInsets) -> some View {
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
            StackFallback(depth: backDepth, corners: screenCorners).frame(width: 0, height: 0))
          .background(
            DrawerEdgeSwipe(
              edge: .leading, enabled: !window.drawerOpen && !window.settingsOpen && !window.dictating,
              changed: dragDrawer, ended: settleDrawer
            )
            .frame(width: 0, height: 0))
          .navigationDestination(for: Route.self) {
            RouteScreen(route: $0).safeAreaPadding(safeArea).ignoresSafeArea()
          }
      }
      .tint(Tokens.accent)
      .background(.black)
      // As under a cover, VoiceOver reads only Ask Junior's card or Settings.
      .accessibilityHidden(window.dictating || window.settingsOpen)

      if window.drawerOpen {
        Drawer(safeArea: safeArea)
          .overlay { Color.black.opacity(0.3 * settingsDepth).allowsHitTesting(false) }
          .clipShape(screenCorners)
          // Falls back behind Settings, as the stack falls back behind it.
          .scaleEffect(1 - 0.1 * settingsDepth)
          .offset(x: drawerDrag.map { -(1 - $0) * size.width } ?? 0)
          .background(
            DrawerEdgeSwipe(
              edge: .trailing, enabled: !window.settingsOpen && !window.dictating,
              changed: { dragDrawer(1 - $0) }, ended: { settleDrawer(!$0) }
            )
            .frame(width: 0, height: 0))
          .accessibilityHidden(window.settingsOpen || window.dictating)
          .transition(.move(edge: .leading))
          .zIndex(2)
      }

      if window.settingsOpen {
        // A tap above the card closes it.
        Color.clear.contentShape(Rectangle())
          .onTapGesture(perform: closeSettings)
          .accessibilityHidden(true)
          .zIndex(3)
        settingsCard(height: size.height, safeArea: safeArea)
          .transition(.move(edge: .bottom))
          .zIndex(4)
      }

      dictationLayer
        .safeAreaPadding(safeArea)
        .zIndex(5)
    }
    // The swipe back and the drawer swipes start at the side edges. On iPhone
    // Duo's inner display, the system takes a swipe there first.
    .defersSystemGestures(on: .horizontal)
  }

  /// Ask Junior's card, over the drawer. The drawer does not open while it
  /// shows. A layer, not a full-screen cover, so the card sits on the keyboard.
  private var dictationLayer: some View {
    ZStack {
      if window.dictating {
        DictationSheet().transition(.move(edge: .bottom))
      }
    }
    .animation(.snappy(duration: 0.3), value: window.dictating)
  }

  /// Settings, as a card over the stack and the drawer, which fall back
  /// behind it. A drag down closes it.
  private func settingsCard(height: CGFloat, safeArea: EdgeInsets) -> some View {
    SettingsScreen(close: closeSettings)
      .sentryTrace("Settings")
      .safeAreaPadding(EdgeInsets(top: 0, leading: safeArea.leading, bottom: safeArea.bottom, trailing: safeArea.trailing))
      .clipShape(
        ScreenCorners(
          topLeft: 20, topRight: 20, bottomLeft: screenCorners.bottomLeft, bottomRight: screenCorners.bottomRight))
      .padding(.top, safeArea.top + 8)
      .offset(y: settingsDrag.map { (1 - $0) * height } ?? 0)
      .gesture(
        DragGesture(minimumDistance: 10)
          .onChanged { drag in
            var instant = Transaction()
            instant.disablesAnimations = true
            withTransaction(instant) { settingsDrag = 1 - min(max(drag.translation.height / height, 0), 1) }
          }
          .onEnded { drag in
            // A flick counts the distance it would still travel.
            let close = drag.predictedEndTranslation.height / height > 0.3
            withAnimation(.snappy(duration: 0.25)) {
              settingsDrag = close ? 0 : 1
            } completion: {
              var instant = Transaction()
              instant.disablesAnimations = true
              withTransaction(instant) {
                if close { window.settingsOpen = false }
                settingsDrag = nil
              }
            }
          })
  }

  private func closeSettings() {
    withAnimation(.snappy(duration: 0.3)) { window.settingsOpen = false }
  }

  /// How open Settings is, from 0 to 1.
  private var settingsDepth: CGFloat { settingsDrag ?? (window.settingsOpen ? 1 : 0) }

  /// How far the stack falls back. Behind Settings it falls back as far as the
  /// drawer does, so the drawer still covers it.
  private var backDepth: CGFloat { max(drawerDepth, settingsDepth) }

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
    case .threads: HomeScreen().sentryTrace("Home")
    case .inbox: InboxScreen().sentryTrace("Inbox")
    case .automations: AutomationsScreen().sentryTrace("Automations")
    // A new identity per Space, so each one loads its own list.
    case .space(let space): HomeScreen(space: space).sentryTrace("Space").id(space.id)
    }
  }
}

