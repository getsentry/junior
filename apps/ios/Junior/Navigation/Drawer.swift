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
  var build = AppBuild.current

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
          NavRow(label: "Go to thread", icon: "search", active: false) {
            window.go(.threads)
            window.focusSearch = true
          }
          // Beside the list, an open Thread keeps Threads current.
          NavRow(
            label: "Threads",
            active: window.place == .threads && (split || window.path.isEmpty)
          ) {
            window.go(.threads)
          }
          NavRow(label: "Inbox", count: app.inboxCount, active: window.place == .inbox) {
            window.go(.inbox)
          }
          NavRow(label: "Automations", active: window.place == .automations) {
            window.go(.automations)
          }
          spaces
          Rectangle().fill(Tokens.borderSubtle).frame(height: 1)
            .padding(.top, 12)
            .padding(.bottom, 8)
          NavRow(label: "Settings", active: false) {
            withAnimation(.snappy(duration: 0.3)) { window.settingsOpen = true }
          }
          NavRow(label: "Code", active: false, external: true) { window.openOnWeb("/code") }
          NavRow(label: "System", active: false, external: true) { window.openOnWeb("/system") }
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
        build: build,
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
    .task(id: app.threadsVersion) { await app.refreshSpaces() }
  }

  @ViewBuilder private var spaces: some View {
    if !app.spaces.isEmpty {
      Text("Spaces")
        .type(.xs, .semibold)
        .foregroundStyle(Tokens.textMuted)
        .padding(.horizontal, 12)
        .padding(.top, 12)
        .accessibilityAddTraits(.isHeader)
      ForEach(app.spaces) { space in
        NavRow(label: space.name, active: isOpen(space)) { window.go(.space(space)) }
      }
    }
  }

  private func isOpen(_ space: Space) -> Bool {
    guard case .space(let open) = window.place else { return false }
    return open.id == space.id
  }
}

#if DEBUG
  @MainActor private func drawer(
    spaces: [Space] = Space.previews, place: Place = .threads, _ scheme: ColorScheme = .dark
  ) -> some View {
    let app = AppModel.preview(spaces: spaces)
    let window = WindowModel(app: app)
    window.place = place
    // A fixed build, or its commit would change the snapshot each time.
    return Drawer(build: AppBuild(info: ["CFBundleShortVersionString": "0.314.0"]))
      .environment(app)
      .environment(window)
      .preferredColorScheme(scheme)
  }

  #Preview("No Spaces") { drawer(spaces: []) }
  #Preview("Spaces") { drawer() }
  #Preview("Space open") { drawer(place: .space(Space.previews[0])) }
  #Preview("Space open, light") { drawer(place: .space(Space.previews[0]), .light) }
#endif
