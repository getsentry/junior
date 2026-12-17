import SwiftUI
import WidgetKit

/// The widgets that the app embeds. They only show data; to act, a tap
/// opens the app.
@main
struct JuniorWidgetBundle: WidgetBundle {
  init() {
    startSentry()
  }

  var body: some Widget {
    InboxWidget()
    AutomationsWidget()
    ThreadLiveActivity()
  }
}
