import JuniorComponents
import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass

extension View {
  /// Swipe the card left to archive it, or to restore it when `archived`, as
  /// in Gmail. The card follows the finger over a strip with the action's
  /// icon. A release past `SwipeToArchive.threshold`, or a fast flick, slides
  /// the card off and calls `action`. A shorter swipe snaps back, and a
  /// vertical drag scrolls the list.
  func swipeToArchive(archived: Bool, action: @escaping () -> Void) -> some View {
    modifier(SwipeToArchive(archived: archived, action: action))
  }
}

struct SwipeToArchive: ViewModifier {
  let archived: Bool
  let action: () -> Void
  @State private var offset: CGFloat = 0
  @State private var width: CGFloat = 0

  static let threshold: CGFloat = 96
  private static let tint = Color.palette(.emerald, 600)

  private var armed: Bool { -offset >= Self.threshold }

  func body(content: Content) -> some View {
    content
      .offset(x: offset)
      .background(alignment: .trailing) {
        if offset < 0 {
          RoundedRectangle(cornerRadius: 8)
            .fill(armed ? Self.tint : Tokens.fillHover)
            .overlay(alignment: .trailing) {
              Icon(archived ? "archive-restore" : "archive", size: 18)
                .foregroundStyle(armed ? Color.white : Tokens.textMuted)
                .padding(.trailing, 24)
            }
            .accessibilityHidden(true)
        }
      }
      .onGeometryChange(for: CGFloat.self) { proxy in
        proxy.size.width
      } action: { width in
        self.width = width
      }
      .gesture(LeftPan(changed: changed, ended: ended))
      .sensoryFeedback(.impact(weight: .light), trigger: armed) { _, new in new }
  }

  private func changed(_ translation: CGFloat) {
    offset = min(translation, 0)
  }

  private func ended(_ translation: CGFloat, velocity: CGFloat) {
    // A flick counts the distance it would still travel.
    guard -(translation + velocity * 0.15) >= Self.threshold else {
      withAnimation(.snappy) { offset = 0 }
      return
    }
    withAnimation(.easeOut(duration: 0.2)) {
      offset = -width
    } completion: {
      action()
      offset = 0
    }
  }
}

/// A pan that starts only when the finger first moves left more than up or
/// down. The list's scroll waits for it to fail, so a vertical drag scrolls
/// and a leftward one never does.
private struct LeftPan: UIGestureRecognizerRepresentable {
  let changed: (CGFloat) -> Void
  let ended: (CGFloat, CGFloat) -> Void

  func makeUIGestureRecognizer(context: Context) -> Recognizer { Recognizer() }

  func handleUIGestureRecognizerAction(_ recognizer: Recognizer, context: Context) {
    let translation = recognizer.translation(in: recognizer.view).x
    switch recognizer.state {
    case .began, .changed: changed(translation)
    case .ended: ended(translation, recognizer.velocity(in: recognizer.view).x)
    case .cancelled, .failed: ended(0, 0)
    default: break
    }
  }

  final class Recognizer: UIPanGestureRecognizer {
    private var start: CGPoint?

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
      if start == nil { start = touches.first?.location(in: view) }
      super.touchesBegan(touches, with: event)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
      if state == .possible, let start, let point = touches.first?.location(in: view) {
        let dx = point.x - start.x
        let dy = point.y - start.y
        // Decide once the finger leaves a small slop.
        if hypot(dx, dy) > 8, dx >= 0 || abs(dy) > abs(dx) {
          state = .failed
          return
        }
      }
      super.touchesMoved(touches, with: event)
    }

    override func reset() {
      super.reset()
      start = nil
    }

    // The list's scroll waits for this pan to fail. The drawer's edge swipe
    // already makes every other gesture wait for it, so it is left out, as
    // are the other cards' pans.
    override func shouldBeRequiredToFail(by other: UIGestureRecognizer) -> Bool {
      other is UIPanGestureRecognizer && !(other is UIScreenEdgePanGestureRecognizer) && !(other is Recognizer)
    }
  }
}
