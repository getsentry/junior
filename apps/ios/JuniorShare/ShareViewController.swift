import SwiftUI
import UIKit

/// The share sheet's entry point (`NSExtensionPrincipalClass`). It shows
/// `ShareView` with what the person shared, and ends the request when they
/// send or cancel.
final class ShareViewController: UIViewController {
  override func viewDidLoad() {
    super.viewDidLoad()
    startSentry()
    let context = extensionContext
    let providers = (context?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
    let host = UIHostingController(
      rootView: ShareView(
        providers: providers,
        onSent: { context?.completeRequest(returningItems: nil) },
        onCancel: { context?.cancelRequest(withError: CocoaError(.userCancelled)) }))
    addChild(host)
    host.view.frame = view.bounds
    host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(host.view)
    host.didMove(toParent: self)
  }
}
