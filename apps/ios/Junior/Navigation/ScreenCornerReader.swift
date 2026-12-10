import SwiftUI

/// Reports the corner radius of the window's screen, so the phone stack can
/// keep it as it falls back behind the drawer.
struct ScreenCornerReader: UIViewRepresentable {
  var read: (CGFloat) -> Void

  func makeUIView(context: Context) -> Probe { Probe(read: read) }
  func updateUIView(_ probe: Probe, context: Context) { probe.read = read }

  final class Probe: UIView {
    var read: (CGFloat) -> Void

    init(read: @escaping (CGFloat) -> Void) {
      self.read = read
      super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { nil }

    // A view that fills the window and is concentric with it has the
    // screen's radius once it is laid out.
    override func didMoveToWindow() {
      super.didMoveToWindow()
      guard let window else { return }
      let screen = UIView(frame: window.bounds)
      screen.cornerConfiguration = .corners(radius: .containerConcentric())
      window.addSubview(screen)
      screen.layoutIfNeeded()
      let radius = screen.effectiveRadius(corner: .topLeft)
      screen.removeFromSuperview()
      DispatchQueue.main.async { [read] in read(radius) }
    }
  }
}
