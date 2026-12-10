import SwiftUI

/// Reports the corners of the window's screen, so the phone stack and the
/// drawer can match them. It reads them again when the window changes size,
/// as when iPhone Duo opens or closes onto its other display, or turns.
struct ScreenCornerReader: UIViewRepresentable {
  var read: (ScreenCorners) -> Void

  func makeUIView(context: Context) -> Probe { Probe(read: read) }
  func updateUIView(_ probe: Probe, context: Context) { probe.read = read }

  final class Probe: UIView {
    var read: (ScreenCorners) -> Void
    /// The window size that the corners were read at.
    private var windowSize: CGSize?

    init(read: @escaping (ScreenCorners) -> Void) {
      self.read = read
      super.init(frame: .zero)
      isUserInteractionEnabled = false
    }

    required init?(coder: NSCoder) { nil }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      measure()
    }

    // The probe fills the root view, so it lays out again when the window
    // moves to another display or turns.
    override func layoutSubviews() {
      super.layoutSubviews()
      measure()
    }

    // A view that fills the window and is concentric with it has the
    // screen's corners once it is laid out.
    private func measure() {
      guard let window, window.bounds.size != windowSize else { return }
      windowSize = window.bounds.size
      let screen = UIView(frame: window.bounds)
      screen.cornerConfiguration = .corners(radius: .containerConcentric())
      window.addSubview(screen)
      screen.layoutIfNeeded()
      let measured = ScreenCorners(
        topLeft: screen.effectiveRadius(corner: .topLeft),
        topRight: screen.effectiveRadius(corner: .topRight),
        bottomLeft: screen.effectiveRadius(corner: .bottomLeft),
        bottomRight: screen.effectiveRadius(corner: .bottomRight))
      screen.removeFromSuperview()
      DispatchQueue.main.async { [read] in read(measured) }
    }
  }
}
