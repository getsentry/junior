import SwiftUI
import UIKit

/// The composer's microphone. Hold it to dictate and let go to finish, or
/// drag away before you let go to cancel. A tap starts hands-free
/// dictation for one message, and a second tap finishes it. A quick double
/// tap, to start or while it listens, locks it on through sends, as a
/// double tap on Shift does. It shows no spinner: the preview shows each
/// step.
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
  /// When the tap that started dictation ended, to see a double tap.
  @State private var tapEndedAt: Date?
  /// This press is the second tap of a double tap.
  @State private var locks = false
  /// A tap on unlocked dictation finishes it after `doubleTapGap`, unless a
  /// second tap locks it.
  @State private var pendingFinish: Task<Void, Never>?

  /// A press shorter than this is a tap.
  private static let tapDuration: TimeInterval = 0.35
  /// The most time between the two taps of a double tap.
  private static let doubleTapGap: TimeInterval = 0.3
  /// How far a hold drags from the button before letting go cancels.
  private static let cancelDistance: CGFloat = 60
  private static let recording = Color.palette(.rose, 500)

  private var listening: Bool { dictation.phase == .listening }

  /// Starting or listening: the button shows as on from the first tap.
  private var on: Bool {
    if case .preparing = dictation.phase { return true }
    return listening
  }

  public var body: some View {
    label
      .frame(width: 36, height: 36)
      .background {
        RoundedRectangle(cornerRadius: 6)
          .fill(on ? Self.recording : Tokens.surfaceRaised)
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
      .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(on ? Color.clear : Tokens.borderEmphasis))
      .hitArea()
      .gesture(Press { phase, location in press(phase, at: location) })
      .onChange(of: dictation.isActive) { _, active in
        if !active {
          (pressedAt, dragsAway) = (nil, false)
          pendingFinish?.cancel()
          pendingFinish = nil
        }
      }
      .sensoryFeedback(.impact(weight: .medium), trigger: dictation.locked) { _, locked in locked }
      .sensoryFeedback(trigger: dictation.phase) { old, new in
        if new == .listening { return .start }
        return old == .listening ? .stop : nil
      }
      .accessibilityElement()
      .accessibilityLabel(accessibilityLabel)
      .accessibilityValue(dictation.locked ? "Locked on" : "")
      .accessibilityAddTraits(.isButton)
      .accessibilityAction { dictation.phase == .idle ? dictation.start() : dictation.finish() }
      .accessibilityActions {
        if dictation.isActive, !dictation.locked { Button("Keep dictation on") { dictation.locked = true } }
        if dictation.isActive { Button("Cancel dictation") { dictation.cancel() } }
      }
      .accessibilityIdentifier("composer-dictate")
  }

  @ViewBuilder private var label: some View {
    switch dictation.phase {
    case .idle, .finishing, .revealing:
      Icon("mic", size: 14).foregroundStyle(Tokens.text)
    case .preparing, .listening:
      Icon(dragsAway ? "x" : "mic", size: 14).foregroundStyle(.white)
        // A small lock on the mic's corner, as caps lock marks Shift.
        .overlay(alignment: .bottomTrailing) {
          if dictation.locked, !dragsAway {
            Icon("lock-keyhole", size: 8)
              .foregroundStyle(Self.recording)
              .padding(2)
              .background(.white, in: Circle())
              .offset(x: 7, y: 6)
          }
        }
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
      let secondTap =
        pendingFinish != nil || tapEndedAt.map { Date.now.timeIntervalSince($0) < Self.doubleTapGap } == true
      locks = !startedByPress && !dictation.locked && secondTap
      pendingFinish?.cancel()
      pendingFinish = nil
      tapEndedAt = nil
      if startedByPress { dictation.start() }
    case .changed:
      let distance = hypot(location.x - pressedFrom.x, location.y - pressedFrom.y)
      dragsAway = startedByPress && distance > Self.cancelDistance
    case .ended, .cancelled:
      let start = pressedAt
      pressedAt = nil
      guard let start else { return }
      let tap = Date.now.timeIntervalSince(start) < Self.tapDuration
      if locks {
        dictation.locked = true
      } else if !startedByPress, tap, !dictation.locked {
        pendingFinish = Task {
          do { try await Task.sleep(for: .seconds(Self.doubleTapGap)) } catch { return }
          pendingFinish = nil
          dictation.finish()
        }
      } else if !startedByPress {
        dictation.finish()
      } else if dragsAway {
        dictation.cancel()
      } else if !tap {
        dictation.finish()
      } else {
        tapEndedAt = .now
      }
      locks = false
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
