import SwiftUI

/// An edge swipe that moves the drawer with the finger: from the leading
/// edge at a place's root it opens the drawer, and on the phone from the
/// trailing edge over the drawer it closes it. A pushed screen in the phone
/// stack keeps the swipe back.
struct DrawerEdgeSwipe: UIViewControllerRepresentable {
  var edge: HorizontalEdge
  /// Whether a swipe can start. The swipe that opens the drawer does nothing
  /// while the drawer is open.
  var enabled = true
  /// The drawer's width, when it covers less than the screen.
  var width: CGFloat?
  /// How far across the drawer's width the finger is, from 0 to 1.
  var changed: (CGFloat) -> Void
  /// Whether the swipe went far enough to finish.
  var ended: (Bool) -> Void

  func makeUIViewController(context: Context) -> Controller {
    Controller(edge: edge, width: width, changed: changed, ended: ended)
  }

  func updateUIViewController(_ controller: Controller, context: Context) {
    controller.enabled = enabled
    controller.width = width
    controller.changed = changed
    controller.ended = ended
  }

  final class Controller: UIViewController, UIGestureRecognizerDelegate {
    let edge: HorizontalEdge
    // Checked only as a swipe starts: a drag that opens the drawer goes on.
    var enabled = true
    var width: CGFloat?
    var changed: (CGFloat) -> Void
    var ended: (Bool) -> Void
    private let swipe = UIScreenEdgePanGestureRecognizer()

    init(edge: HorizontalEdge, width: CGFloat?, changed: @escaping (CGFloat) -> Void, ended: @escaping (Bool) -> Void) {
      self.edge = edge
      self.width = width
      self.changed = changed
      self.ended = ended
      super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    // The window's root view holds both the stack and the drawer over it. A
    // sheet is not in it, so a swipe in a sheet leaves the drawer alone.
    override func viewDidAppear(_ animated: Bool) {
      super.viewDidAppear(animated)
      var root: UIViewController = self
      while let parent = root.parent { root = parent }
      guard swipe.view == nil, let host = root.view else { return }
      let rtl = host.effectiveUserInterfaceLayoutDirection == .rightToLeft
      swipe.edges = (edge == .leading) != rtl ? .left : .right
      swipe.addTarget(self, action: #selector(swiped))
      swipe.delegate = self
      host.addGestureRecognizer(swipe)
    }

    override func viewDidDisappear(_ animated: Bool) {
      super.viewDidDisappear(animated)
      swipe.view?.removeGestureRecognizer(swipe)
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
      enabled && navigationController.map { $0.viewControllers.count == 1 } ?? true
    }

    // A list's scroll or a row's tap starts only after a touch at the edge
    // turns out not to be the swipe.
    func gestureRecognizer(
      _ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
    ) -> Bool { true }

    @objc private func swiped() {
      guard let host = swipe.view, host.bounds.width > 0 else { return }
      // Away from the edge the swipe starts at.
      let direction: CGFloat = swipe.edges == .left ? 1 : -1
      let width = min(self.width ?? host.bounds.width, host.bounds.width)
      let distance = swipe.translation(in: host).x * direction
      switch swipe.state {
      case .began, .changed:
        changed(min(max(distance / width, 0), 1))
      case .ended:
        // A flick counts the distance it would still travel.
        let projected = distance + swipe.velocity(in: host).x * direction * 0.15
        ended(projected / width > 0.5)
      case .cancelled, .failed:
        ended(false)
      default:
        break
      }
    }
  }
}
