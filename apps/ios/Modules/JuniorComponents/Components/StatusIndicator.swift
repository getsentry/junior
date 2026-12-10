import JuniorKit
import SwiftUI

/// The web's `StatusIndicator`: an amber dot for needs input, a red dot for
/// failed, a rippling ring for working, and nothing otherwise. Read the state
/// from `treeState` for a row with a tree. The row says the state, so
/// VoiceOver skips it.
public struct StatusIndicator: View {
  public let state: ConversationStatus

  public init(state: ConversationStatus) {
    self.state = state
  }

  public var body: some View {
    Group {
      switch state {
      case .needsInput: Dot(color: Tokens.needsYou)
      case .failed: Dot(color: Tokens.failed)
      case .working: WorkingRing()
      default: EmptyView()
      }
    }
    .frame(width: 14, height: 14)
    .accessibilityHidden(true)
  }
}

/// A thin ring that sends a fainter ring out as it fades; only the ring
/// under Reduce Motion.
private struct WorkingRing: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var rippling = false

  var body: some View {
    ZStack {
      Circle().stroke(lineWidth: 1).frame(width: 7, height: 7)
      if !reduceMotion {
        Circle().stroke(lineWidth: 1).frame(width: 7, height: 7)
          .scaleEffect(rippling ? 2 : 1)
          .opacity(rippling ? 0 : 0.6)
          .animation(.easeOut(duration: 1.6).repeatForever(autoreverses: false), value: rippling)
          .onAppear { rippling = true }
      }
    }
    .foregroundStyle(Tokens.textMuted)
  }
}
