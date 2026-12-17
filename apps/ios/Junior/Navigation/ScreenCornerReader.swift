import SwiftUI

/// Reports the corners of the window's screen, so the phone stack and the
/// drawer can match them. It reads them again when the window lays out or the
/// scene's geometry changes, as when iPhone Duo opens or closes onto its other
/// display, or turns.
struct ScreenCornerReader: UIViewRepresentable {
  var read: (ScreenCorners) -> Void

  func makeUIView(context: Context) -> Probe { Probe(read: read) }
  func updateUIView(_ probe: Probe, context: Context) { probe.read = read }

  final class Probe: UIView {
    var read: (ScreenCorners) -> Void
    /// The corners last reported.
    private var corners: ScreenCorners?
    private var geometry: NSKeyValueObservation?

    init(read: @escaping (ScreenCorners) -> Void) {
      self.read = read
      super.init(frame: .zero)
      isUserInteractionEnabled = false
    }

    required init?(coder: NSCoder) { nil }

    // When the phone turns, the window can lay out before the screen's corners
    // follow, as from upside down to landscape. They follow by the run loop's
    // next pass after the scene's geometry changes.
    override func didMoveToWindow() {
      super.didMoveToWindow()
      geometry = window?.windowScene?.observe(\.effectiveGeometry) { [weak self] _, _ in
        DispatchQueue.main.async { MainActor.assumeIsolated { self?.measure() } }
      }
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
      guard let window else { return }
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
      guard measured != corners else { return }
      corners = measured
      DispatchQueue.main.async { [read] in read(measured) }
    }
  }
}
