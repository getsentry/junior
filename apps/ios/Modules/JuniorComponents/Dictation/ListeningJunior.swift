import SwiftUI

/// Shown while dictation runs, in place of the keyboard or under the Ask
/// Junior sheet's field: Junior with a chat bubble whose bars move with the
/// microphone level.
public struct ListeningJunior: View {
  let dictation: Dictation
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  public init(dictation: Dictation) {
    self.dictation = dictation
  }

  /// A quiet room still shows some motion, so the microphone reads as on.
  private static let floor = 0.08

  public var body: some View {
    let level = dictation.phase == .listening ? max(Double(dictation.level), Self.floor) : 0
    // The crop cuts Junior at its bottom and left edges, so it sits in the
    // bottom-leading corner, where those cuts meet the edges of the view.
    ZStack(alignment: .bottomLeading) {
      Color.clear
      HStack(alignment: .top, spacing: 0) {
        Image("JuniorCutout")
          .resizable()
          .interpolation(.high)
          .scaledToFit()
          .frame(width: 160, height: 160)
          .scaleEffect(reduceMotion ? 1 : 1 + 0.05 * level, anchor: .bottom)
        Bubble(level: level, reduceMotion: reduceMotion)
          .padding(.top, 8)
      }
    }
    .animation(.easeOut(duration: 0.12), value: level)
    .ignoresSafeArea()
    .accessibilityHidden(true)
  }
}

/// A chat bubble with its tail toward Junior, holding level bars.
private struct Bubble: View {
  let level: Double
  let reduceMotion: Bool

  /// Each bar's share of the level and its speed, so the bars move apart.
  private static let bars: [(weight: Double, speed: Double)] = [
    (0.55, 7.3), (0.85, 9.1), (1, 6.2), (0.75, 8.4), (0.5, 10.7),
  ]

  var body: some View {
    TimelineView(.animation(paused: reduceMotion)) { timeline in
      let time = reduceMotion ? 0 : timeline.date.timeIntervalSinceReferenceDate
      HStack(spacing: 4) {
        ForEach(Self.bars.indices, id: \.self) { index in
          let bar = Self.bars[index]
          let wobble = 0.7 + 0.3 * sin(time * bar.speed)
          Capsule()
            .fill(Color.palette(.rose, 500))
            .frame(width: 4, height: 4 + 24 * level * bar.weight * wobble)
        }
      }
      .frame(height: 28)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
    .background(alignment: .bottomLeading) {
      ZStack(alignment: .bottomLeading) {
        RoundedRectangle(cornerRadius: 16).fill(Tokens.surfaceRaised)
        Tail().fill(Tokens.surfaceRaised).frame(width: 12, height: 12).offset(x: -6, y: 2)
      }
    }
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
