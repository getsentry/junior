import JuniorComponents
import JuniorState
import SwiftUI

/// The dashboard's wide layout (`ThreadWorkspace.tsx`): the place's
/// list beside the open item. Opening an item from the list replaces the
/// open item; links inside it push over it in its own stack.
struct SplitShell<Content: View>: View {
  @Environment(WindowModel.self) private var window
  @ViewBuilder var list: Content

  var body: some View {
    GeometryReader { columns(around: $0.bookFold) }
  }

  /// When iPhone Duo is folded like a book, the list fills the side before
  /// the fold and the open item the side after it, so neither column spans
  /// the fold.
  private func columns(around fold: CGRect?) -> some View {
    HStack(spacing: 0) {
      list
        .environment(\.splitColumn, .list)
        .frame(width: fold?.minX ?? 360)
      Rectangle().fill(Tokens.border).frame(width: 1)
        .frame(width: fold?.width ?? 1)
        .ignoresSafeArea()
      NavigationStack(path: pushed) {
        openItem
          .navigationDestination(for: Route.self) { RouteScreen(route: $0) }
      }
      .frame(maxWidth: .infinity)
    }
  }

  /// Screens pushed over the open item: the rest of `window.path`.
  private var pushed: Binding<[Route]> {
    Binding(
      get: { Array(window.path.dropFirst()) },
      set: { window.path = Array(window.path.prefix(1)) + $0 })
  }

  @ViewBuilder private var openItem: some View {
    if let route = window.path.first {
      // A new identity per item, so each screen loads its own item.
      RouteScreen(route: route, column: .detailRoot).id(route)
    } else {
      switch window.place {
      case .threads: NewThreadPane()
      // A new identity per Space, so a draft stays out of another Space.
      case .space(let space): NewThreadPane(space: space).id(space.id)
      case .inbox, .automations: Tokens.bg.ignoresSafeArea().toolbar(.hidden, for: .navigationBar)
      }
    }
  }
}
