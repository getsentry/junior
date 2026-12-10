import JuniorAutomations
import JuniorComponents
import JuniorConversations
import JuniorInbox
import JuniorSettings
import JuniorState
import SwiftUI

/// One window: the current place under one navigation stack, with the
/// drawer over it. With regular width and room for both columns (an iPad),
/// the place's list and the open item show side by side.
struct RootView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.horizontalSizeClass) private var sizeClass
  @State private var window: WindowModel
  @State private var inbox = InboxModel()
  /// How open the drawer is while a finger drags it, from 0 to 1.
  @State private var drawerDrag: CGFloat?
  /// The corner radius of the screen, for the stack as it falls back.
  @State private var screenCornerRadius: CGFloat = 0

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
          shell(
            split: sizeClass == .regular && ($0.size.width >= splitMinWidth || $0.bookFold != nil),
            width: $0.size.width,
            height: $0.size.height,
            safeArea: $0.safeAreaInsets)
        }
      }
    }
    .background(Tokens.bg.ignoresSafeArea())
    .background(ScreenCornerReader { screenCornerRadius = $0 }.frame(width: 0, height: 0))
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
  }

  /// Open the dictation sheet that Ask Junior asked for. It waits while the
  /// onboarding is open: one view shows one sheet at a time. Read the live
  /// value, because another window may have taken the request.
  private func openDictationIfRequested() {
    guard app.dictationRequested, !window.voiceOnboarding else { return }
    app.dictationRequested = false
    window.dictating = true
  }

  private func shell(split: Bool, width: CGFloat, height: CGFloat, safeArea: EdgeInsets) -> some View {
    @Bindable var window = window
    return ZStack {
      Group {
        if split {
          SplitShell { placeRoot }
        } else {
          // The stack falls back behind the drawer as the drawer opens. Its
          // frame stops at the safe areas, so the card under it reaches past
          // them to the screen's edges.
          let scale = 1 - 0.1 * drawerDepth
          // Scaling shrinks the corners too, so they keep the screen's radius.
          let cardRadius = screenCornerRadius / scale
          let screen = EdgeInsets(
            top: -safeArea.top, leading: -safeArea.leading, bottom: -safeArea.bottom, trailing: -safeArea.trailing)
          ZStack {
            RoundedRectangle(cornerRadius: cardRadius).fill(Tokens.bg).padding(screen)
            NavigationStack(path: $window.path) {
              placeRoot
                .background(SwipeBackEnabler().frame(width: 0, height: 0))
                .background(
                  DrawerEdgeSwipe(edge: .leading, changed: dragDrawer, ended: settleDrawer)
                    .frame(width: 0, height: 0))
                .navigationDestination(for: Route.self) { RouteScreen(route: $0) }
            }
          }
          .overlay {
            RoundedRectangle(cornerRadius: cardRadius).fill(.black.opacity(0.3 * drawerDepth)).padding(screen)
              .allowsHitTesting(false)
          }
          .scaleEffect(
            scale,
            anchor: UnitPoint(x: 0.5, y: 0.5 + (safeArea.bottom - safeArea.top) / (2 * max(height, 1))))
          .background(Color.black.padding(screen))
        }
      }
      .tint(Tokens.accent)

      if window.drawerOpen {
        if split {
          Tokens.overlay.ignoresSafeArea()
            .onTapGesture { withAnimation(.snappy(duration: 0.25)) { window.drawerOpen = false } }
            .transition(.opacity)
            .zIndex(1)
        }
        // A side panel over a wide screen; the whole screen on a phone.
        Drawer(split: split)
          .frame(maxWidth: split ? 360 : .infinity)
          .frame(maxWidth: .infinity, alignment: .leading)
          .offset(x: drawerDrag.map { -(1 - $0) * width } ?? 0)
          .background {
            if !split {
              DrawerEdgeSwipe(edge: .trailing, changed: { dragDrawer(1 - $0) }, ended: { settleDrawer(!$0) })
                .frame(width: 0, height: 0)
            }
          }
          .transition(.move(edge: .leading))
          .zIndex(2)
      }
    }
  }

  /// How open the drawer is, from 0 to 1, during a drag or the open and
  /// close animations.
  private var drawerDepth: CGFloat { drawerDrag ?? (window.drawerOpen ? 1 : 0) }

  private func dragDrawer(_ open: CGFloat) {
    if !window.drawerOpen {
      var instant = Transaction()
      instant.disablesAnimations = true
      withTransaction(instant) { window.drawerOpen = true }
    }
    drawerDrag = open
  }

  /// Finish a drag: slide the drawer the rest of the way open or closed.
  private func settleDrawer(_ open: Bool) {
    withAnimation(.snappy(duration: 0.25)) {
      drawerDrag = open ? 1 : 0
    } completion: {
      drawerDrag = nil
      if !open {
        var instant = Transaction()
        instant.disablesAnimations = true
        withTransaction(instant) { window.drawerOpen = false }
      }
    }
  }

  @ViewBuilder private var placeRoot: some View {
    switch window.place {
    case .conversations: HomeScreen()
    case .inbox: InboxScreen()
    case .automations: AutomationsScreen()
    }
  }
}
