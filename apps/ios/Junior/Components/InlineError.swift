import SwiftUI

/// Red one-line error, as `InlineError` renders it.
struct InlineError: View {
  let text: String

  var body: some View {
    Text(text)
      .type(.xs)
      .foregroundStyle(Color.palette(.rose, 300))
      .fixedSize(horizontal: false, vertical: true)
  }
}
