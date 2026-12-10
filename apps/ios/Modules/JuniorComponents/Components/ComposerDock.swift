import SwiftUI

/// The docked composer frame (`ComposerDock.tsx`). `above` (queued
/// messages) sits flush on the composer, inside the dock, with no hairline.
public struct ComposerDock<Above: View, Content: View>: View {
  public var hasAbove = false
  @ViewBuilder var above: Above
  @ViewBuilder public var content: Content
  @Environment(\.verticalBarEdge) private var verticalBarEdge
  @State private var occluded: CGFloat = 0

  public init(
    hasAbove: Bool = false,
    @ViewBuilder above: () -> Above,
    @ViewBuilder content: () -> Content
  ) {
    self.hasAbove = hasAbove
    self.above = above()
    self.content = content()
  }

  public var body: some View {
    VStack(spacing: 0) {
      above.readableWidth()
      content
        .padding(.horizontal, 8)
        .padding(.top, hasAbove ? 0 : 6)
        .padding(.bottom, 6)
        .readableWidth()
    }
    .padding(barSide, occluded)
    .background(Tokens.bg)
    .hairline(.top, hasAbove ? .clear : Tokens.borderSubtle)
    // The vertical bar's controls sit at its top, so the dock spans the bar's
    // column and stays clear only of what the hardware covers, such as a camera.
    .ignoresSafeArea(.container, edges: barSide)
    .onGeometryChange(for: CGFloat.self) { [edge = verticalBarEdge] proxy in
      edge.map { proxy.occlusionDepth(from: $0) } ?? 0
    } action: {
      occluded = $0
    }
  }

  private var barSide: Edge.Set {
    switch verticalBarEdge {
    case .leading: .leading
    case .trailing: .trailing
    case nil: []
    }
  }
}

extension ComposerDock where Above == EmptyView {
  public init(@ViewBuilder content: () -> Content) {
    self.init(hasAbove: false, above: { EmptyView() }, content: content)
  }
}
