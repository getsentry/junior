import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// The Spaces that the viewer is a member of (`listSpaces`), by name.
public struct SpacesScreen: View {
  @Environment(AppModel.self) private var app
  /// Nil until the first load.
  @State private var spaces: [Space]?
  @State private var error: JuniorAPIError?
  @State private var creating = false

  public init() {}

  public var body: some View {
    VStack(spacing: 0) {
      AppHeader(title: app.agentName) {
        Button {
          creating = true
        } label: {
          Icon("plus", size: 20)
            .foregroundStyle(Tokens.text)
            .frame(width: 40, height: 40)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressableStyle())
        .accessibilityLabel("New Space")
      }
      ScrollView {
        VStack(alignment: .leading, spacing: 8) {
          PageTitle(title: "Spaces").padding(.bottom, 8)
          content
        }
        .padding(16)
      }
      .refreshable { await load() }
    }
    .background(Tokens.bg)
    .toolbar(.hidden, for: .navigationBar)
    .task(id: app.threadsVersion) { await load() }
    .sheet(isPresented: $creating) { NewSpaceSheet() }
  }

  @ViewBuilder private var content: some View {
    if let spaces {
      if spaces.isEmpty {
        EmptyBox(text: "You are not a member of a Space yet.")
      }
      ForEach(spaces) { SpaceRow(space: $0) }
      if error != nil {
        Text("Could not refresh. Pull to try again.").type(.xs).foregroundStyle(Tokens.textMuted)
      }
    } else if let error {
      EmptyBox(text: error.localizedDescription) { Task { await load() } }
    } else {
      ForEach(0..<3, id: \.self) { _ in
        Skeleton(width: 180, height: 16)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(16)
          .listCard()
      }
    }
  }

  private func load() async {
    do {
      spaces = try await app.call(.listSpaces, as: SpaceList.self).spaces
      error = nil
    } catch let error as JuniorAPIError {
      self.error = error
    } catch {}
  }
}

#if DEBUG
  extension SpacesScreen {
    fileprivate init(previewing spaces: [Space]) {
      _spaces = State(initialValue: spaces)
    }

    fileprivate func previewed(_ scheme: ColorScheme = .dark) -> some View {
      let app = AppModel.preview
      return environment(app).environment(WindowModel(app: app)).preferredColorScheme(scheme)
    }
  }

  #Preview("Spaces") { SpacesScreen(previewing: Space.previews).previewed() }
  #Preview("Spaces, light") { SpacesScreen(previewing: Space.previews).previewed(.light) }
  #Preview("No Spaces") { SpacesScreen(previewing: []).previewed() }
#endif
