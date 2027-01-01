import JuniorKit
import SwiftUI

extension View {
  /// A text input: `text-sm` with `py-2`, as the web input.
  public func dashboardInput() -> some View {
    font(.dashboard(.sm))
      .foregroundStyle(Tokens.text)
      .padding(.horizontal, 12)
      .frame(height: 37)
      .background(Tokens.ink, in: RoundedRectangle(cornerRadius: 6))
      .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Tokens.borderEmphasis))
  }

  /// A text input that grows with its lines, in the same surface.
  public func dashboardTextArea() -> some View {
    self.type(.sm)
      .foregroundStyle(Tokens.text)
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .background(Tokens.ink, in: RoundedRectangle(cornerRadius: 6))
      .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Tokens.borderEmphasis))
  }

  /// List card: radius 8, `border-subtle`, `fill-faint`; stronger while its
  /// item is open beside the list. The 1pt inset matches CSS, where a border
  /// adds to the box.
  public func listCard(radius: CGFloat = 8, selected: Bool = false) -> some View {
    padding(1)
      .background(selected ? Tokens.fillHover : Tokens.fillFaint, in: RoundedRectangle(cornerRadius: radius))
      .overlay(
        RoundedRectangle(cornerRadius: radius).strokeBorder(selected ? Tokens.borderEmphasis : Tokens.borderSubtle))
  }

  /// Cap content at the dashboard's reading width (`max-w-[52.5rem]`) and
  /// center it, so lines stay short on a wide screen.
  public func readableWidth() -> some View {
    frame(maxWidth: 840).frame(maxWidth: .infinity)
  }

  /// Panel card: radius 8, `border-subtle`, `surface-panel`.
  public func panelCard(radius: CGFloat = 8) -> some View {
    padding(1)
      .background(Tokens.surfacePanel, in: RoundedRectangle(cornerRadius: radius))
      .overlay(RoundedRectangle(cornerRadius: radius).strokeBorder(Tokens.borderSubtle))
  }

  /// A 1pt hairline on one edge.
  public func hairline(_ edge: VerticalEdge, _ color: Color = Tokens.border) -> some View {
    overlay(alignment: edge == .top ? .top : .bottom) {
      Rectangle().fill(color).frame(height: 1)
    }
  }
}
