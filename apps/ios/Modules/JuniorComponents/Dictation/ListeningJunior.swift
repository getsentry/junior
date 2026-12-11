import SwiftUI

/// Shown while dictation runs, in place of the keyboard or, without one,
/// under the composer: Junior with a chat bubble whose bars move with the
/// microphone level. Junior pops each time new words come in. The keyboard
/// button, in the top-trailing corner, brings the keyboard back, so the
/// person can type while dictation listens. `sendInset` is the distance from
/// this view's trailing edge to the composer's Send button, so the keyboard
/// button lines up under it.
public struct ListeningJunior: View {
  let dictation: Dictation
  let sendInset: CGFloat
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  /// The default fits a docked composer: the dock's 8pt and the buttons' 8pt.
  public init(dictation: Dictation, sendInset: CGFloat = 16) {
    self.dictation = dictation
    self.sendInset = sendInset
  }

  /// A quiet room still shows some motion, so the microphone reads as on.
  private static let floor = 0.08
  /// One size in every place Junior listens, in place of the keyboard or
  /// under a composer.
  private static let size: CGFloat = 160

  public var body: some View {
    let level = dictation.phase == .listening ? max(Double(dictation.level), Self.floor) : 0
    let words = dictation.preview.split(whereSeparator: \.isWhitespace).count
    TimelineView(.animation(paused: reduceMotion)) { timeline in
      let time = reduceMotion ? 0 : timeline.date.timeIntervalSinceReferenceDate
      // The crop cuts Junior at its bottom and left edges, so it sits in the
      // bottom-leading corner, where those cuts meet the edges of the view.
      ZStack(alignment: .bottomLeading) {
        Color.clear
        HStack(alignment: .top, spacing: 0) {
          junior(level: level, time: time, pops: reduceMotion ? 0 : words)
            .accessibilityHidden(true)
          Bubble(level: level, time: time)
            .padding(.top, 8)
            .accessibilityHidden(true)
        }
        if dictation.phase == .listening {
          keyboardButton
            .padding(.top, 8)
            .padding(.trailing, sendInset)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
        }
      }
    }
    .animation(.easeOut(duration: 0.12), value: level)
    .ignoresSafeArea()
  }

  /// The size of `SendButton`, so their edges line up.
  private var keyboardButton: some View {
    Button {
      dictation.typing = true
    } label: {
      Icon("keyboard", size: 16)
        .foregroundStyle(Tokens.text)
        .frame(width: 40, height: 36)
        .background(Tokens.surfaceRaised, in: RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Tokens.borderEmphasis))
        .hitArea()
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Show keyboard")
  }

  /// Junior leans into loud speech, sways while it listens, and pops when
  /// `pops` changes.
  private func junior(level: Double, time: Double, pops: Int) -> some View {
    let sway = reduceMotion ? 0 : 3 * sin(time * 1.7) + 6 * level * sin(time * 8.3)
    return Image("JuniorCutout")
      .resizable()
      .interpolation(.high)
      .scaledToFit()
      .frame(width: Self.size, height: Self.size)
      .scaleEffect(reduceMotion ? 1 : 1 + 0.1 * level, anchor: .bottom)
      .rotationEffect(.degrees(sway), anchor: .bottom)
      .keyframeAnimator(initialValue: Pop(), trigger: pops) { content, pop in
        content
          .scaleEffect(pop.scale, anchor: .bottom)
          .rotationEffect(.degrees(pop.tilt), anchor: .bottom)
      } keyframes: { _ in
        KeyframeTrack(\.scale) {
          CubicKeyframe(1.12, duration: 0.08)
          SpringKeyframe(1, duration: 0.45, spring: .bouncy)
        }
        KeyframeTrack(\.tilt) {
          CubicKeyframe(-8, duration: 0.08)
          SpringKeyframe(0, duration: 0.5, spring: .bouncy)
        }
      }
  }
}

/// Junior's zoom and tilt for one pop.
private struct Pop {
  var scale = 1.0
  var tilt = 0.0
}

/// A chat bubble with its tail toward Junior, holding level bars. It swells
/// with the level and floats while Junior listens.
private struct Bubble: View {
  let level: Double
  let time: Double

  /// Each bar's share of the level and its speed, so the bars move apart.
  private static let bars: [(weight: Double, speed: Double)] = [
    (0.55, 7.3), (0.85, 9.1), (1, 6.2), (0.75, 8.4), (0.5, 10.7),
  ]

  var body: some View {
    HStack(spacing: 4) {
      ForEach(Self.bars.indices, id: \.self) { index in
        let bar = Self.bars[index]
        let wobble = 0.6 + 0.4 * sin(time * bar.speed)
        Capsule()
          .fill(Color.palette(.rose, 500))
          .frame(width: 4, height: 4 + 32 * level * bar.weight * wobble)
      }
    }
    .frame(height: 36)
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
    .background(alignment: .bottomLeading) {
      ZStack(alignment: .bottomLeading) {
        RoundedRectangle(cornerRadius: 16).fill(Tokens.surfaceRaised)
        Tail().fill(Tokens.surfaceRaised).frame(width: 12, height: 12).offset(x: -6, y: 2)
      }
    }
    .scaleEffect(1 + 0.15 * level, anchor: .bottomLeading)
    .rotationEffect(.degrees(2 * level * sin(time * 5.1)), anchor: .bottomLeading)
    .offset(y: 3 * sin(time * 2.2))
  }
}

/// The bubble's tail: a corner that points down and to the left.
private struct Tail: Shape {
  func path(in rect: CGRect) -> Path {
    var path = Path()
    path.move(to: CGPoint(x: rect.maxX, y: rect.minY))
    path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
    path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - rect.height / 3))
    path.closeSubpath()
    return path
  }
}

extension View {
  /// Shows `ListeningJunior` under a docked composer while `dictation` runs
  /// and the field has no focus. With focus, the field shows Junior in place
  /// of the keyboard, so Junior never shows twice.
  public func listeningJuniorBelow(dictation: Dictation, focused: Bool) -> some View {
    modifier(ListeningJuniorBelow(dictation: dictation, focused: focused))
  }
}

private struct ListeningJuniorBelow: ViewModifier {
  let dictation: Dictation
  let focused: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var shows: Bool { dictation.isActive && !focused }

  func body(content: Content) -> some View {
    VStack(spacing: 0) {
      content
      // It fills what it gets, so it needs a height: Junior's 160pt and some room.
      if shows { ListeningJunior(dictation: dictation).frame(height: 176).background(Tokens.bg) }
    }
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: shows)
  }
}
