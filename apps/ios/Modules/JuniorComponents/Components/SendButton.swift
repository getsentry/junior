import SwiftUI

/// Send button: `text-solid` fill with an inverse icon; muted when disabled.
/// During a `countdown` to a send by itself, a ring around it empties.
public struct SendButton: View {
  public let enabled: Bool
  public let countdown: ClosedRange<Date>?
  public let action: () -> Void

  public init(enabled: Bool, countdown: ClosedRange<Date>? = nil, action: @escaping () -> Void) {
    self.enabled = enabled
    self.countdown = countdown
    self.action = action
  }

  public var body: some View {
    Button(action: action) {
      Icon("send", size: 14)
        .foregroundStyle(enabled ? Tokens.textInverse : Tokens.textMuted)
        .frame(width: 40, height: 36)
        .background(enabled ? Tokens.textSolid : Tokens.fillHover, in: RoundedRectangle(cornerRadius: 6))
        .overlay { if let countdown { CountdownRing(countdown: countdown) } }
        .hitArea()
    }
    // The label shows its own disabled colors; `.plain` would dim them again
    // (`disabled:!opacity-100` on the web).
    .buttonStyle(UndimmedButtonStyle())
    .disabled(!enabled)
    .accessibilityLabel("Send")
    .accessibilityIdentifier("composer-send")
  }
}

/// The share of `countdown` that is left, as a ring just outside the button.
private struct CountdownRing: View {
  let countdown: ClosedRange<Date>

  var body: some View {
    TimelineView(.animation) { timeline in
      let total = countdown.upperBound.timeIntervalSince(countdown.lowerBound)
      let left = total > 0 ? countdown.upperBound.timeIntervalSince(timeline.date) / total : 0
      RoundedRectangle(cornerRadius: 8)
        .trim(from: 0, to: min(1, max(0, left)))
        .stroke(Color.palette(.rose, 500), style: StrokeStyle(lineWidth: 2, lineCap: .round))
        .padding(-3)
    }
    .accessibilityHidden(true)
  }
}
