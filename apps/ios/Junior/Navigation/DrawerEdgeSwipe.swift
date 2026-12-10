import SwiftUI

/// Opens the drawer with an edge swipe at a place's root on the phone stack,
/// where there is nothing to go back to. A pushed screen keeps the swipe back.
struct DrawerEdgeSwipe: UIViewControllerRepresentable {
  var open: () -> Void

  func makeUIViewController(context: Context) -> Controller { Controller(open: open) }
  func updateUIViewController(_ controller: Controller, context: Context) { controller.open = open }

  final class Controller: UIViewController, UIGestureRecognizerDelegate {
    var open: () -> Void
    private let swipe = UIScreenEdgePanGestureRecognizer()

    init(open: @escaping () -> Void) {
      self.open = open
      super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidAppear(_ animated: Bool) {
      super.viewDidAppear(animated)
      guard swipe.view == nil, let stack = navigationController?.view else { return }
      swipe.edges = stack.effectiveUserInterfaceLayoutDirection == .rightToLeft ? .right : .left
      swipe.addTarget(self, action: #selector(swiped))
      swipe.delegate = self
      stack.addGestureRecognizer(swipe)
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
      navigationController?.viewControllers.count == 1
    }

    // A list's scroll or a row's tap starts only after a touch at the edge
    // turns out not to be the swipe.
    func gestureRecognizer(
      _ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
    ) -> Bool { true }

    @objc private func swiped() {
      if swipe.state == .began { open() }
    }
  }
}
