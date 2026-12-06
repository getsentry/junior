import SwiftUI

/// Red one-line error, as `InlineError` renders it.
public struct InlineError: View {
  public let text: String

  public init(text: String) {
    self.text = text
  }

  public var body: some View {
    Text(text)
      .type(.xs)
      .foregroundStyle(Color.palette(.rose, 300))
      .fixedSize(horizontal: false, vertical: true)
  }
}
