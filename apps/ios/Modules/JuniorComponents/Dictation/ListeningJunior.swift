import SwiftUI

/// Shown while dictation runs, in place of the keyboard or under the Ask
/// Junior sheet's field: Junior with a chat bubble that move with the
/// microphone level. Each new word flies from Junior's mouth up toward the
/// composer, and Junior pops as it goes.
public struct ListeningJunior: View {
  let dictation: Dictation
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var flights: [Flight] = []
  /// Words of the preview that already flew.
  @State private var flown = 0
  /// Counts the bursts of new words, so each one pops Junior.
  @State private var bursts = 0

  public init(dictation: Dictation) {
    self.dictation = dictation
  }

  /// A quiet room still shows some motion, so the microphone reads as on.
  private static let floor = 0.08
  private static let size: CGFloat = 160
  /// Junior's mouth in the art, as a share of its width and height.
  private static let mouth = UnitPoint(x: 0.59, y: 0.64)
  /// A long guess at once flies only its last words, so they stay readable.
  private static let maxBurst = 4

  public var body: some View {
    let level = dictation.phase == .listening ? max(Double(dictation.level), Self.floor) : 0
    TimelineView(.animation(paused: reduceMotion)) { timeline in
      let time = reduceMotion ? 0 : timeline.date.timeIntervalSinceReferenceDate
      // The crop cuts Junior at its bottom and left edges, so it sits in the
      // bottom-leading corner, where those cuts meet the edges of the view.
      ZStack(alignment: .bottomLeading) {
        Color.clear
        HStack(alignment: .top, spacing: 0) {
          junior(level: level, time: time)
          Bubble(level: level, time: time)
            .padding(.top, 8)
        }
        GeometryReader { proxy in
          let mouth = CGPoint(
            x: Self.size * Self.mouth.x, y: proxy.size.height - Self.size * (1 - Self.mouth.y))
          ForEach(flights) { flight in
            FlyingWord(flight: flight, date: timeline.date, from: mouth, width: proxy.size.width)
          }
        }
      }
    }
    .animation(.easeOut(duration: 0.12), value: level)
    .onAppear { flown = Self.words(in: dictation.preview).count }
    .onChange(of: dictation.preview) { _, preview in launch(preview) }
    .ignoresSafeArea()
    .accessibilityHidden(true)
  }

  /// Junior leans into loud speech, sways while it listens, and pops when
  /// words fly.
  private func junior(level: Double, time: Double) -> some View {
    let sway = reduceMotion ? 0 : 1.5 * sin(time * 1.7) + 3 * level * sin(time * 8.3)
    return Image("JuniorCutout")
      .resizable()
      .interpolation(.high)
      .scaledToFit()
      .frame(width: Self.size, height: Self.size)
      .scaleEffect(reduceMotion ? 1 : 1 + 0.1 * level, anchor: .bottom)
      .rotationEffect(.degrees(sway), anchor: .bottom)
      .keyframeAnimator(initialValue: Pop(), trigger: bursts) { content, pop in
        content
          .scaleEffect(x: pop.stretch, y: 2 - pop.stretch, anchor: .bottom)
          .rotationEffect(.degrees(pop.tilt), anchor: .bottom)
      } keyframes: { _ in
        KeyframeTrack(\.stretch) {
          CubicKeyframe(1.06, duration: 0.07)
          SpringKeyframe(1, duration: 0.4, spring: .bouncy)
        }
        KeyframeTrack(\.tilt) {
          CubicKeyframe(-4, duration: 0.07)
          SpringKeyframe(0, duration: 0.4, spring: .bouncy)
        }
      }
  }

  /// Flies the words that `preview` adds. A guess that drops words only
  /// moves the count back, so the words that replace them fly.
  private func launch(_ preview: String) {
    let words = Self.words(in: preview)
    defer { flown = words.count }
    guard !reduceMotion, words.count > flown else { return }
    let now = Date()
    flights.removeAll { now.timeIntervalSince($0.start) > Flight.duration }
    let nextID = (flights.last?.id ?? 0) + 1
    for (offset, word) in words[flown...].suffix(Self.maxBurst).enumerated() {
      flights.append(
        Flight(id: nextID + offset, word: String(word), start: now.addingTimeInterval(Double(offset) * 0.09)))
    }
    bursts += 1
  }

  private static func words(in text: String) -> [Substring] {
    text.split(whereSeparator: \.isWhitespace)
  }
}

/// Junior's squash and stretch for one burst of words.
private struct Pop {
  var stretch = 1.0
  var tilt = 0.0
}

/// One word on its way from Junior's mouth to the composer.
private struct Flight: Identifiable {
  static let duration = 1.2
  let id: Int
  let word: String
  let start: Date

  /// From -1 to 1: where along the top the word lands, and its tilt. Fixed
  /// by `id`, so neighboring words spread out.
  var spread: Double { Double((id * 7) % 9) / 4 - 1 }
}

/// Draws `flight` at `date`: it bursts out of the mouth at `from`, arcs
/// right, and rises past the top of the view, fading as it reaches the
/// composer.
private struct FlyingWord: View {
  let flight: Flight
  let date: Date
  let from: CGPoint
  let width: CGFloat

  var body: some View {
    let t = date.timeIntervalSince(flight.start) / Flight.duration
    if t > 0, t < 1 {
      let eased = t * t * (3 - 2 * t)
      let reach = max(width - from.x - 60, 80)
      let end = CGPoint(x: from.x + reach * (0.35 + 0.25 * flight.spread), y: -12)
      let control = CGPoint(x: from.x + 70 + 30 * flight.spread, y: from.y - 10)
      let point = Self.curve(from, control, end, eased)
      let grow = min(1, t / 0.2)
      Text(verbatim: flight.word)
        .font(.dashboard(.base, .semibold))
        .foregroundStyle(Tokens.text)
        .fixedSize()
        .scaleEffect(0.3 + 0.7 * grow - 0.15 * eased)
        .rotationEffect(.degrees(10 * flight.spread * (1 - eased)))
        .opacity(min(1, t / 0.1) * min(1, (1 - t) / 0.35))
        .position(point)
    }
  }

  /// The point at `t` on the quadratic curve from `a` through `b` to `c`.
  private static func curve(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint, _ t: CGFloat) -> CGPoint {
    let u = 1 - t
    return CGPoint(
      x: u * u * a.x + 2 * u * t * b.x + t * t * c.x,
      y: u * u * a.y + 2 * u * t * b.y + t * t * c.y)
  }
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
