import SwiftUI
import UIKit

/// The composer's microphone. Hold it to dictate and let go to finish, or
/// drag away before you let go to cancel. A tap starts hands-free
/// dictation, and a second tap finishes it.
public struct DictationButton: View {
  let dictation: Dictation

  public init(dictation: Dictation) {
    self.dictation = dictation
  }

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var pressedAt: Date?
  @State private var pressedFrom: CGPoint = .zero
  @State private var startedByPress = false
  @State private var dragsAway = false

  /// A press shorter than this is a tap.
  private static let tapDuration: TimeInterval = 0.35
  /// How far a hold drags from the button before letting go cancels.
  private static let cancelDistance: CGFloat = 60
  private static let recording = Color.palette(.rose, 500)

  private var listening: Bool { dictation.phase == .listening }

  public var body: some View {
    label
      .frame(width: 36, height: 36)
      .background {
        RoundedRectangle(cornerRadius: 6)
          .fill(listening ? Self.recording : Tokens.surfaceRaised)
          .background {
            // A halo that follows the input level.
            if listening, !reduceMotion {
              RoundedRectangle(cornerRadius: 8)
                .fill(Self.recording.opacity(0.3))
                .scaleEffect(1 + 0.35 * CGFloat(dictation.level))
                .animation(.easeOut(duration: 0.1), value: dictation.level)
            }
          }
      }
      .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(listening ? Color.clear : Tokens.borderEmphasis))
      .hitArea()
      .gesture(Press { phase, location in press(phase, at: location) })
      .onChange(of: dictation.isActive) { _, active in
        if !active { (pressedAt, dragsAway) = (nil, false) }
      }
      .sensoryFeedback(trigger: dictation.phase) { old, new in
        if new == .listening { return .start }
        return old == .listening ? .stop : nil
      }
      .accessibilityElement()
      .accessibilityLabel(accessibilityLabel)
      .accessibilityAddTraits(.isButton)
      .accessibilityAction { dictation.phase == .idle ? dictation.start() : dictation.finish() }
      .accessibilityActions {
        if dictation.isActive { Button("Cancel dictation") { dictation.cancel() } }
      }
      .accessibilityIdentifier("composer-dictate")
  }

  @ViewBuilder private var label: some View {
    switch dictation.phase {
    case .idle:
      Icon("mic", size: 14).foregroundStyle(Tokens.text)
    case .listening:
      Icon(dragsAway ? "x" : "mic", size: 14).foregroundStyle(.white)
    case .preparing, .finishing, .revealing:
      ProgressView().controlSize(.mini)
    }
  }

  private var accessibilityLabel: String {
    switch dictation.phase {
    case .idle: "Dictate"
    case .preparing: "Starting dictation"
    case .listening: "Stop dictation"
    case .finishing, .revealing: "Finishing dictation"
    }
  }

  // A SwiftUI `DragGesture` can end while the finger is still down, without
  // calling `onEnded`, so the release never arrives. UIKit reports it.
  private func press(_ phase: UIGestureRecognizer.State, at location: CGPoint) {
    switch phase {
    case .began:
      pressedAt = .now
      pressedFrom = location
      startedByPress = dictation.phase == .idle
      if startedByPress { dictation.start() }
    case .changed:
      let distance = hypot(location.x - pressedFrom.x, location.y - pressedFrom.y)
      dragsAway = startedByPress && distance > Self.cancelDistance
    case .ended, .cancelled:
      let start = pressedAt
      pressedAt = nil
      guard let start else { return }
      if !startedByPress {
        dictation.finish()
      } else if dragsAway {
        dictation.cancel()
      } else if Date.now.timeIntervalSince(start) >= Self.tapDuration {
        dictation.finish()
      }
      dragsAway = false
    default:
      break
    }
  }
}

/// A touch from down to up, reported in window coordinates, so a composer
/// that moves under the finger, such as when Junior shows under it, does not
/// read as a drag.
private struct Press: UIGestureRecognizerRepresentable {
  let action: (UIGestureRecognizer.State, CGPoint) -> Void

  func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
    let recognizer = UILongPressGestureRecognizer()
    recognizer.minimumPressDuration = 0
    recognizer.allowableMovement = .greatestFiniteMagnitude
    return recognizer
  }

  func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
    action(recognizer.state, context.converter.location(in: .global))
  }
}
