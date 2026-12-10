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
          shell(split: sizeClass == .regular && ($0.size.width >= splitMinWidth || $0.bookFold != nil))
        }
      }
    }
    .background(Tokens.bg.ignoresSafeArea())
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

  private func shell(split: Bool) -> some View {
    @Bindable var window = window
    return ZStack {
      Group {
        if split {
          SplitShell { placeRoot }
        } else {
          NavigationStack(path: $window.path) {
            placeRoot
              .background(SwipeBackEnabler().frame(width: 0, height: 0))
              .background(
                DrawerEdgeSwipe { withAnimation(.snappy(duration: 0.25)) { window.drawerOpen = true } }
                  .frame(width: 0, height: 0))
              .navigationDestination(for: Route.self) { RouteScreen(route: $0) }
          }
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
          .transition(.move(edge: .leading))
          .zIndex(2)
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
