import SwiftUI

/// Keeps the edge swipe back working while screens hide the navigation bar
/// and draw their own header. Scoped to this app's stack.
struct SwipeBackEnabler: UIViewControllerRepresentable {
  func makeUIViewController(context: Context) -> Controller { Controller() }
  func updateUIViewController(_ controller: Controller, context: Context) {}

  final class Controller: UIViewController, UIGestureRecognizerDelegate {
    override func viewDidAppear(_ animated: Bool) {
      super.viewDidAppear(animated)
      navigationController?.interactivePopGestureRecognizer?.delegate = self
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
      guard let navigationController, navigationController.viewControllers.count > 1 else { return false }
      // Drop the composer's focus as the swipe starts, so the keyboard does
      // not stay up over the screen underneath and type into the one leaving.
      navigationController.view.endEditing(true)
      return true
    }
  }
}
