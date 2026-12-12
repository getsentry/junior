import JuniorComponents
import SwiftUI

/// Junior beside the dictation countdown slider, while the countdown sends. At the shortest time it is
/// on fire, sweats, and shakes. In the middle it is calm. Toward the longest
/// time it shivers in the snow, and at the end it is frozen in an ice cube.
struct CountdownJunior: View {
  let seconds: Int
  let range: ClosedRange<Int>
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private static let size: CGFloat = 96
  private static let width: CGFloat = 150
  private static let height: CGFloat = 150
  /// It draws at `size` and shows at this share of it.
  private static let scale: CGFloat = 0.4

  /// Where `seconds` is in `range`, from 0 to 1.
  private var position: Double {
    clamp(Double(seconds - range.lowerBound) / Double(range.upperBound - range.lowerBound))
  }
  /// 1 at the shortest time, down to `minimumMood` just under the middle.
  /// 0 from the middle on.
  private var heat: Double { position < 0.5 ? mood(rising: (0.5 - position) / 0.5) : 0 }
  /// 0 under the middle. From `minimumMood` at the middle to 1 at the
  /// longest time.
  private var cold: Double { position >= 0.5 ? mood(rising: (position - 0.5) / 0.5) : 0 }

  /// Every time shows fire or snow, never Junior alone.
  private static let minimumMood = 0.25

  private func mood(rising share: Double) -> Double {
    Self.minimumMood + (1 - Self.minimumMood) * clamp(share)
  }
  /// The ice cube shows over the last part of the cold.
  private var ice: Double { clamp((cold - 0.6) / 0.4) }

  var body: some View {
    TimelineView(.animation(paused: reduceMotion)) { timeline in
      let time = reduceMotion ? 0 : timeline.date.timeIntervalSinceReferenceDate
      ZStack(alignment: .bottom) {
        Color.clear
        flames(time: time)
        junior(time: time)
        sweat(time: time)
        iceCube
        snow(time: time)
      }
    }
    .frame(width: Self.width, height: Self.height)
    .clipped()
    .scaleEffect(Self.scale)
    .frame(width: Self.width * Self.scale, height: Self.height * Self.scale)
    .animation(.easeOut(duration: 0.25), value: seconds)
    .accessibilityHidden(true)
  }

  private func junior(time: Double) -> some View {
    // Fast jitter from fear, a slower shiver from cold, and none once frozen.
    let shake = 3 * heat * sin(time * 61) + 1.5 * cold * (1 - ice) * sin(time * 37)
    let tint = Color(
      red: 1 - 0.45 * cold,
      green: 1 - 0.35 * heat - 0.12 * cold,
      blue: 1 - 0.55 * heat)
    return Image("JuniorCutout")
      .resizable()
      .interpolation(.high)
      .scaledToFit()
      .frame(width: Self.size, height: Self.size)
      // Less color first, so the cold tint reads as blue, not green.
      .saturation(1 - 0.7 * cold)
      .colorMultiply(tint)
      // It cowers from the fire.
      .scaleEffect(x: 1 + 0.04 * heat, y: 1 - 0.1 * heat, anchor: .bottom)
      .offset(x: reduceMotion ? 0 : shake)
      .padding(.bottom, 12)
  }

  /// Flames rise behind Junior. The hotter it is, the more of them.
  private func flames(time: Double) -> some View {
    let count = Int((heat * 9).rounded(.up))
    return ZStack(alignment: .bottom) {
      ForEach(0..<count, id: \.self) { index in
        let seed = Double(index)
        let phase = reduceMotion ? 0.3 : fraction(time * (0.9 + 0.13 * seed) + seed * 0.37)
        Image(systemName: "flame.fill")
          .font(.system(size: 22 + 10 * fraction(seed * 0.61)))
          .foregroundStyle(
            LinearGradient(
              colors: [Color.palette(.yellow, 500), Color.palette(.orange, 500), Color.palette(.red, 500)],
              startPoint: .bottom, endPoint: .top)
          )
          .scaleEffect(0.6 + 0.6 * (1 - phase), anchor: .bottom)
          .opacity((1 - phase) * min(1, heat * 2))
          .offset(x: (fraction(seed * 0.73) - 0.5) * 110, y: -phase * 70 - 6)
      }
    }
  }

  /// Sweat drops fall from Junior's head once the heat is high.
  private func sweat(time: Double) -> some View {
    ZStack {
      ForEach(0..<2, id: \.self) { index in
        let side = index == 0 ? -1.0 : 1.0
        let phase = reduceMotion ? 0.2 : fraction(time * 1.4 + Double(index) * 0.5)
        Image(systemName: "drop.fill")
          .font(.system(size: 10))
          .foregroundStyle(Color.palette(.sky, 500))
          .opacity(clamp((heat - 0.3) / 0.3) * (1 - phase))
          .offset(x: side * (Self.size / 2 - 4 + 6 * phase), y: -Self.size + 20 * phase)
      }
    }
  }

  /// Snowflakes fall over the whole width. The colder it is, the more of them.
  private func snow(time: Double) -> some View {
    let count = Int((cold * 12).rounded(.up))
    return ZStack(alignment: .top) {
      Color.clear
      ForEach(0..<count, id: \.self) { index in
        let seed = Double(index)
        let phase = reduceMotion ? fraction(seed * 0.29) : fraction(time * (0.25 + 0.04 * seed) + seed * 0.41)
        Image(systemName: "snowflake")
          .font(.system(size: 9 + 7 * fraction(seed * 0.53)))
          .foregroundStyle(Color.palette(.cyan, 500))
          .rotationEffect(.degrees(reduceMotion ? 0 : time * 40 + seed * 30))
          .opacity(min(1, cold * 2) * (phase < 0.85 ? 1 : (1 - phase) / 0.15))
          .offset(
            x: (fraction(seed * 0.67) - 0.5) * 140 + (reduceMotion ? 0 : 8 * sin(time * 1.3 + seed)),
            y: phase * Self.height - 10)
      }
    }
  }

  /// A clear block around Junior, with a frosted edge and a glint.
  private var iceCube: some View {
    let side = Self.size + 20
    return RoundedRectangle(cornerRadius: 16)
      .fill(Color.palette(.cyan, 500).opacity(0.22))
      .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Color.white.opacity(0.75), lineWidth: 2))
      .overlay(alignment: .topLeading) {
        Capsule()
          .fill(Color.white.opacity(0.7))
          .frame(width: 26, height: 6)
          .rotationEffect(.degrees(-35))
          .offset(x: 12, y: 18)
      }
      .frame(width: side, height: side)
      .padding(.bottom, 2)
      .scaleEffect(0.85 + 0.15 * ice, anchor: .bottom)
      .opacity(ice)
  }
}

private func clamp(_ value: Double) -> Double { min(1, max(0, value)) }

/// The part of `value` after the decimal point, from 0 to 1.
private func fraction(_ value: Double) -> Double { value - value.rounded(.down) }
