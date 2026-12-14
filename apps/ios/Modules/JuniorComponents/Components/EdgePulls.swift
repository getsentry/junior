import SwiftUI

/// What pulling a scroll view past one of its edges does.
public struct EdgePull: Sendable {
  let verb: String?
  let run: @Sendable () async -> Void

  /// Release past the edge to run `run`. `verb` finishes "Pull to …".
  public static func action(_ verb: String, run: @escaping @Sendable () async -> Void) -> EdgePull {
    EdgePull(verb: verb, run: run)
  }

  /// Nothing more on this edge; the pull says so.
  public static let end = EdgePull(verb: nil, run: {})
}

extension View {
  /// Hints in the space that a pull past the top or bottom edge opens, and
  /// the action a release past `EdgePulls.threshold` runs.
  public func edgePulls(top: EdgePull? = nil, bottom: EdgePull? = nil) -> some View {
    modifier(EdgePulls(top: top, bottom: bottom))
  }
}

struct EdgePulls: ViewModifier {
  let top: EdgePull?
  let bottom: EdgePull?
  @State private var pulled = Overscroll()
  @State private var running: VerticalEdge?

  static let threshold: CGFloat = 64

  func body(content: Content) -> some View {
    content
      .onScrollGeometryChange(for: Overscroll.self, of: { Overscroll($0) }) { _, new in pulled = new }
      .onScrollPhaseChange { old, new in
        guard old == .interacting, new != .interacting, running == nil, let edge = armed,
          let pull = edge == .top ? top : bottom, pull.verb != nil
        else { return }
        running = edge
        Task {
          await pull.run()
          running = nil
        }
      }
      .overlay(alignment: .top) { hint(top, .top, distance: pulled.top) }
      .overlay(alignment: .bottom) { hint(bottom, .bottom, distance: pulled.bottom) }
      .sensoryFeedback(.impact(weight: .light), trigger: armed) { _, new in new != nil }
  }

  /// The edge pulled past the threshold, when it has a pull.
  private var armed: VerticalEdge? {
    if top != nil, pulled.top >= Self.threshold { return .top }
    if bottom != nil, pulled.bottom >= Self.threshold { return .bottom }
    return nil
  }

  @ViewBuilder private func hint(_ pull: EdgePull?, _ edge: VerticalEdge, distance: CGFloat) -> some View {
    if running == edge {
      Spinner()
        .padding(8)
        .background(Tokens.bgElevated, in: Circle())
        .overlay(Circle().strokeBorder(Tokens.borderSubtle))
        .padding(12)
    } else if let pull, distance > 0 {
      let progress = min(distance / Self.threshold, 1)
      PullHint(pull: pull, edge: edge, armed: distance >= Self.threshold)
        .opacity(progress)
        .offset(y: (1 - progress) * (edge == .top ? -16 : 16))
        .padding(12)
    }
  }
}

/// How far a scroll view is pulled past its top and bottom edges.
struct Overscroll: Equatable {
  var top: CGFloat = 0
  var bottom: CGFloat = 0

  init() {}

  init(_ geometry: ScrollGeometry) {
    let insets = geometry.contentInsets
    let maxOffset = max(geometry.contentSize.height + insets.bottom - geometry.containerSize.height, -insets.top)
    top = max(-(geometry.contentOffset.y + insets.top), 0)
    bottom = max(geometry.contentOffset.y - maxOffset, 0)
  }
}

private struct PullHint: View {
  let pull: EdgePull
  let edge: VerticalEdge
  let armed: Bool

  var body: some View {
    VStack(spacing: 2) {
      if let verb = pull.verb {
        HStack(spacing: 6) {
          Icon(edge == .top ? "arrow-down" : "arrow-up", size: 14)
            .rotationEffect(.degrees(armed ? 180 : 0))
          Text(label(verb)).type(.xs, .medium)
        }
      } else {
        Text("That's everything we've got").type(.xs, .medium)
        Text(verbatim: "Sampled at 100%. No more breadcrumbs.").type(.xs)
      }
    }
    .foregroundStyle(Tokens.textMuted)
    .animation(.snappy(duration: 0.2), value: armed)
  }

  private func label(_ verb: String) -> String {
    if armed { return "Release to \(verb)" }
    return edge == .top ? "Pull to \(verb)" : "Pull up to \(verb)"
  }
}
