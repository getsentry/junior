import SwiftUI
import WidgetKit

@main
struct JuniorWidgets: WidgetBundle {
  init() {
    startSentry()
  }

  var body: some Widget {
    ThreadLiveActivity()
  }
}
