import JuniorState
import SwiftUI

/// The mobile dashboard header (`DashboardHeader.tsx`): 40 | fill | 40 grid,
/// 56pt tall, translucent canvas, `border-strong` hairline. A pushed screen
/// leads with Back and its title, as a Conversation does; a place leads with
/// the menu and the agent name.
public struct AppHeader<Trailing: View, Below: View>: View {
  public enum Leading {
    case menu
    case back
  }

  @Environment(WindowModel.self) private var window
  @Environment(\.splitColumn) private var column
  @Environment(\.showsSystemBack) private var showsSystemBack
  public var title: String
  public var leading: Leading = .menu
  public var trailing: Trailing
  public var below: Below

  public init(
    title: String, leading: Leading = .menu, @ViewBuilder trailing: () -> Trailing,
    @ViewBuilder below: () -> Below
  ) {
    self.title = title
    self.leading = leading
    self.trailing = trailing()
    self.below = below()
  }

  public var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        if column == .detailRoot {
          // The open item beside the list has nothing to go back to. The slot
          // keeps titles aligned.
          Color.clear.frame(width: 40, height: 40)
        } else if leading == .back && showsSystemBack {
          // The system Back shows at the top of the vertical bar instead.
        } else {
          Button {
            switch leading {
            case .menu: withAnimation(.snappy(duration: 0.25)) { window.drawerOpen = true }
            // Pops the window's path: `dismiss()` here leaves the Conversation open.
            case .back: if !window.path.isEmpty { window.path.removeLast() }
            }
          } label: {
            Icon(leading == .menu ? "menu" : "arrow-left", size: 20)
              .foregroundStyle(Tokens.text)
              .frame(width: 40, height: 40)
              .contentShape(Rectangle())
          }
          .buttonStyle(PressableStyle())
          .accessibilityLabel(leading == .menu ? "Open navigation" : "Back")
        }

        Text(title)
          // A pushed screen's title: Outfit 14 medium, from the leading edge.
          .font(leading == .back ? .dashboard(.sm, .medium, family: .display) : .dashboard(.sm, .semibold))
          .foregroundStyle(Tokens.text)
          .lineLimit(1)
          .frame(maxWidth: .infinity, alignment: leading == .back ? .leading : .center)
          .accessibilityAddTraits(.isHeader)

        trailing
          .frame(width: 40, height: 40)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      // Above `below`, so its buttons keep their taps where the tags tuck under.
      .zIndex(1)
      below
    }
    .background(Tokens.bg.opacity(0.95))
    .hairline(.bottom, Tokens.borderStrong)
  }
}

extension EnvironmentValues {
  /// The side where the system places bars, as on iPhone Duo closed or open
  /// in landscape. A pushed screen then shows the navigation bar for its Back.
  public var verticalBarEdge: HorizontalEdge? {
    guard #available(iOS 27.1, *) else { return nil }
    return toolbarVerticalEdge
  }

  /// The pushed screen shows the system Back in the vertical bar instead of
  /// its header's Back. `RouteScreen` sets it.
  @Entry public var showsSystemBack = false

  /// The header holds the screen's Back: not beside the list, which has
  /// nothing to go back to, and not when the system Back is in a vertical bar.
  public var backInHeader: Bool { splitColumn != .detailRoot && !showsSystemBack }
}

extension AppHeader where Trailing == Color, Below == EmptyView {
  public init(title: String, leading: Leading = .menu) {
    self.init(title: title, leading: leading, trailing: { Color.clear }, below: { EmptyView() })
  }
}

extension AppHeader where Below == EmptyView {
  public init(title: String, leading: Leading = .menu, @ViewBuilder trailing: () -> Trailing) {
    self.init(title: title, leading: leading, trailing: trailing, below: { EmptyView() })
  }
}
