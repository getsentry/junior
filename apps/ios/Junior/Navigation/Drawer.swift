import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// Full-screen navigation drawer (`DashboardHeader.tsx` mobile menu): primary
/// places, account pages, theme, Log out, and the Junior the app is signed in to.
/// `split` makes it a side panel over the list and the open item.
struct Drawer: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  var split = false
  /// On the phone the drawer fills the screen, past the safe areas, so its
  /// header's background reaches the screen's top edge.
  var safeArea = EdgeInsets()
  /// The shell shows Settings its own way: over the drawer on the phone.
  var openSettings: () -> Void

  var body: some View {
    @Bindable var app = app
    VStack(spacing: 0) {
      HStack {
        Text(app.agentName)
          .type(.sm, .semibold)
          .foregroundStyle(Tokens.textSolid)
        Spacer()
        Button {
          withAnimation(.snappy(duration: 0.25)) { window.drawerOpen = false }
        } label: {
          Icon("x", size: 20)
            .foregroundStyle(Tokens.text)
            .frame(width: 40, height: 40)
        }
        .buttonStyle(PressableStyle())
        .accessibilityLabel("Close navigation")
      }
      .padding(.leading, 12)
      .padding(.trailing, 4)
      .padding(.vertical, 8)
      .padding(.top, safeArea.top)
      .padding(.leading, safeArea.leading)
      .padding(.trailing, safeArea.trailing)
      .background(Tokens.surfaceRaised)
      .hairline(.bottom, Tokens.borderSubtle)

      ScrollView {
        VStack(alignment: .leading, spacing: 4) {
          NavRow(label: "Go to conversation", icon: "search", active: false) {
            window.go(.conversations)
            window.focusSearch = true
          }
          // Beside the list, an open Conversation keeps Conversations current.
          NavRow(
            label: "Conversations",
            active: window.place == .conversations && (split ? window.path.first != .settings : window.path.isEmpty)
          ) {
            window.go(.conversations)
          }
          NavRow(label: "Inbox", count: app.inboxCount, countCapped: app.inboxCountCapped, active: window.place == .inbox) {
            window.go(.inbox)
          }
          NavRow(label: "Automations", active: window.place == .automations) {
            window.go(.automations)
          }
          Rectangle().fill(Tokens.borderSubtle).frame(height: 1)
            .padding(.top, 12)
            .padding(.bottom, 8)
          NavRow(label: "Settings", active: window.path.last == .settings, action: openSettings)
          NavRow(label: "Code", active: false) { window.openOnWeb("/code") }
          NavRow(label: "System", active: false) { window.openOnWeb("/system") }
          ThemeRow(theme: $app.theme)
            .padding(.top, 4)
          NavRow(label: "Log out", active: false, action: app.signOut)
        }
        .padding(12)
        .padding(.leading, safeArea.leading)
        .padding(.trailing, safeArea.trailing)
      }

      ServerFooter(
        host: app.server.isDemo ? "Demo" : app.server.baseURL.host() ?? app.server.baseURL.absoluteString,
        version: app.serverVersion,
        checked: app.serverVersionCheckedAt.map(app.clock.clockTime),
        changelogBadge: app.changelogBadge
      ) {
        BundledChangelog.markSeen()
        app.changelogBadge = false
        window.changelogOpen = true
      }
      .padding(.leading, safeArea.leading)
      .padding(.trailing, safeArea.trailing)
      .padding(.bottom, safeArea.bottom)
    }
    .background(Tokens.bgElevated)
    .overlay(alignment: .trailing) {
      if split { Rectangle().fill(Tokens.border).frame(width: 1).ignoresSafeArea() }
    }
  }
}
