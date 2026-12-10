import JuniorKit
import SwiftUI

/// How a stretch of the preview draws. `dim` words are not final yet.
/// `revised` words are new in the final text.
enum RevealStyle: TextAttribute {
  case dim, revised
}

/// Draws `dim` words faint and `revised` words hidden and blurred. As
/// `progress` goes from 0 to 1, both come to full strength.
struct RevealRenderer: TextRenderer {
  var progress: Double

  var animatableData: Double {
    get { progress }
    set { progress = newValue }
  }

  func draw(layout: Text.Layout, in context: inout GraphicsContext) {
    for line in layout {
      for run in line {
        var copy = context
        switch run[RevealStyle.self] {
        case .dim:
          copy.opacity = 0.45 + 0.55 * progress
        case .revised:
          copy.opacity = progress
          copy.addFilter(.blur(radius: 6 * (1 - progress)))
        case nil:
          break
        }
        copy.draw(run)
      }
    }
  }
}

/// The composer's text while dictation runs, with the dictation in `slot`.
/// When the final text arrives, it reveals the words that changed and hands
/// the text, and whether to send it, to `onRevealed`.
struct DictationPreview: View {
  let slot: DictationSlot
  let dictation: Dictation
  var size = ComposerSize.fitting
  let onRevealed: (_ text: String, _ send: Bool) -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var progress = 0.0

  var body: some View {
    let content =
      composed
      .type(.base, lineHeight: 1.625)
      .foregroundStyle(Tokens.text)
      .textRenderer(RevealRenderer(progress: progress))
      .frame(maxWidth: .infinity, alignment: .topLeading)
    ViewThatFits(in: .vertical) {
      content
      ScrollView { content }
        .defaultScrollAnchor(.bottom)
        .scrollIndicators(.hidden)
    }
    .frame(maxHeight: maxHeight, alignment: .top)
    .onChange(of: dictation.phase, initial: true) { _, phase in
      guard phase == .revealing else { return }
      guard !reduceMotion else { return reveal() }
      withAnimation(.easeOut(duration: 0.5)) {
        progress = 1
      } completion: {
        // A cancel during the animation already dropped the text.
        if dictation.phase == .revealing { reveal() }
      }
    }
  }

  private func reveal() {
    let taken = dictation.take()
    onRevealed(taken.text, taken.send)
  }

  private var maxHeight: CGFloat? {
    switch size {
    case .expanded: .infinity
    case .collapsed: MessageTextView.lineHeight * MessageTextView.collapsedLines
    case .fitting, .grown: nil
    }
  }

  private struct Segment {
    var text: String
    var style: RevealStyle?
  }

  private var segments: [Segment] {
    switch dictation.phase {
    case .revealing: dictation.revisions.map { Segment(text: $0.text, style: $0.revised ? .revised : .dim) }
    case .finishing: [Segment(text: dictation.preview, style: .dim)]
    case .preparing(downloading: true): [Segment(text: "Downloading the speech model…", style: .dim)]
    case .idle, .preparing, .listening:
      // The guess is the rest of the preview, with the space that joins it.
      [
        Segment(text: dictation.settled, style: nil),
        Segment(text: String(dictation.preview.dropFirst(dictation.settled.count)), style: .dim),
      ]
    }
  }

  private var composed: Text {
    var parts = segments.filter { !$0.text.isEmpty }
    if parts.isEmpty { parts = [Segment(text: "Listening…", style: .dim)] }
    parts[0].text = String(parts[0].text.drop(while: \.isWhitespace))
    let before = slot.before
    let lead = before.isEmpty || before.last?.isWhitespace == true ? before : before + " "
    let trail = separated(slot.after, from: parts.map(\.text).joined())
    let dictated = parts.reduce(Text(verbatim: lead)) { result, part in
      let piece = Text(verbatim: part.text)
      return Text("\(result)\(part.style.map { piece.customAttribute($0) } ?? piece)")
    }
    return Text("\(dictated)\(Text(verbatim: trail))")
  }
}
