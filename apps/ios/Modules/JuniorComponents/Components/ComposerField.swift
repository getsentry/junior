import JuniorKit
import JuniorState
import SwiftUI
import UIKit

/// The message field: 16pt text, 1.625 line height, at least 48pt tall, as
/// tall as `size` says. It moves `size` between `fitting` and `grown` as the
/// draft changes, and ends `collapsed` once the draft fits. The size buttons
/// show beside the text unless it is `fitting`. With `onSubmit`,
/// Return on a hardware keyboard calls it, and it sends when the composer
/// can. While `dictation` runs, it shows the dictation preview, then puts
/// the final text at the cursor or in place of the selection. While the
/// person types during dictation, it shows what dictation hears faint at the
/// cursor, and puts the final text there. A cursor move keeps the words
/// heard so far where they are, and dictation goes on at the cursor. After
/// `dictation.finishAndSend()`, it calls `sendDictation` once the final
/// text is in. With `onPasteImages`, a paste of images goes to it.
public struct ComposerField: View {
  @Binding public var text: String
  public let placeholder: String
  @Binding public var focused: Bool
  public let dictation: Dictation
  @Binding public var size: ComposerSize
  public var onSubmit: (() -> Void)?
  public var onPasteImages: (([UIImage]) -> Void)?
  public var sendDictation: () -> Void
  @State private var selection = NSRange(location: 0, length: 0)
  @State private var width: CGFloat = 0
  @State private var fieldHeight: CGFloat = 0

  public init(
    text: Binding<String>, placeholder: String, focused: Binding<Bool>, dictation: Dictation,
    size: Binding<ComposerSize>, onSubmit: (() -> Void)? = nil, onPasteImages: (([UIImage]) -> Void)? = nil,
    sendDictation: @escaping () -> Void
  ) {
    self._text = text
    self.placeholder = placeholder
    self._focused = focused
    self.dictation = dictation
    self._size = size
    self.onSubmit = onSubmit
    self.onPasteImages = onPasteImages
    self.sendDictation = sendDictation
  }

  /// Whether the dictation preview shows in place of the text view.
  private var previewing: Bool { dictation.isActive && !dictation.typing }

  /// What the text view shows at the cursor while the person types.
  private var dictating: String? {
    guard dictation.isActive, dictation.typing else { return nil }
    return dictation.preview.isEmpty ? "Listening…" : dictation.preview
  }

  /// Whether the draft, with a running dictation, needs more than the
  /// collapsed lines.
  private var overflows: Bool {
    guard width > 0 else { return false }
    let shown = dictation.isActive ? appendDictation(dictation.preview, to: text) : text
    let collapsed = MessageTextView.lineHeight * MessageTextView.collapsedLines
    return MessageTextView.height(of: shown, width: width) > collapsed + 0.5
  }

  private func resize() {
    let overflows = overflows
    switch size {
    case .fitting, .grown: size = overflows ? .grown : .fitting
    case .collapsed: if !overflows { size = .fitting }
    case .expanded: break
    }
  }

  #if DEBUG
    /// `LaunchArgument.typeDraft`.
    private func typeDraft() async {
      guard LaunchArgument.typeDraft.isOn else { return }
      for word in 0..<300 {
        do { try await Task.sleep(for: .milliseconds(60)) } catch { return }
        text += (text.isEmpty ? "" : " ") + "word\(word)"
      }
    }
  #endif

  private var slot: DictationSlot { DictationSlot(text: text, selection: selection) }

  /// Puts `dictated` at the cursor, or in place of the selection.
  private func insert(_ dictated: String, send: Bool) {
    // A send with nothing heard: filling the slot would space the text apart.
    if dictated.isEmpty { return send ? sendDictation() : () }
    let filled = slot.filled(with: dictated)
    text = filled.text
    selection = NSRange(location: filled.cursor, length: 0)
    if send { sendDictation() }
  }

  public var body: some View {
    HStack(alignment: .top, spacing: 0) {
      VStack(alignment: .leading, spacing: 4) {
        ZStack(alignment: .topLeading) {
          // The text view stays under the preview and keeps focus, and the
          // listening view takes the keyboard's place at its height, so the
          // microphone does not move under a hold.
          MessageTextView(
            text: $text, selection: $selection, focused: $focused,
            keyboardReplacement: previewing
              // Opaque, so the keyboard's own background does not show through.
              ? AnyView(ListeningJunior(dictation: dictation).background(Tokens.bg.ignoresSafeArea())) : nil,
            dictating: dictating, cutDictation: dictation.cut, placeholder: placeholder, onSubmit: onSubmit,
            onPasteImages: onPasteImages, size: size
          )
          .overlay(alignment: .topLeading) {
            if text.isEmpty, dictating == nil {
              Text(placeholder)
                .type(.base, lineHeight: 1.625)
                .foregroundStyle(Tokens.textFaint)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
          }
          .opacity(previewing ? 0 : 1)
          .allowsHitTesting(!previewing)
          .accessibilityHidden(previewing)
          if previewing {
            DictationPreview(slot: slot, dictation: dictation, size: size, onRevealed: insert)
              // Tap the text to stop and fix a word.
              .contentShape(Rectangle())
              .onTapGesture { dictation.finish() }
          }
        }
        .onGeometryChange(for: CGFloat.self) { proxy in
          proxy.size.width
        } action: { width in
          self.width = width
        }
        if let error = dictation.error { InlineError(text: error) }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 12)
      .frame(minHeight: 48, maxHeight: size == .expanded ? .infinity : nil, alignment: .topLeading)
      .onGeometryChange(for: CGFloat.self) { proxy in
        proxy.size.height
      } action: { height in
        fieldHeight = height
      }
      if size != .fitting { ComposerSizeButtons(size: $size, fieldHeight: fieldHeight).padding(8) }
    }
    .onChange(of: text) { dictation.error = nil }
    .onChange(of: dictation.typing) { _, typing in if typing { focused = true } }
    // Without the keyboard, Junior shows again, with its keyboard button.
    .onChange(of: focused) { _, focused in if !focused { dictation.typing = false } }
    // The preview reveals the final text; while typing, the text view shows it.
    .onChange(of: dictation.phase) { _, phase in
      guard phase == .revealing, dictation.typing else { return }
      let taken = dictation.take()
      insert(taken.text, send: taken.send)
    }
    // A Send while dictation listens cut these words, and dictation goes on.
    .onChange(of: dictation.heardToSend) { _, heard in
      guard heard != nil, let heard = dictation.takeHeard() else { return }
      insert(heard, send: true)
    }
    .onChange(of: overflows, initial: true) { resize() }
    // A collapse of a draft that already fits ends at once.
    .onChange(of: size) { resize() }
    // Leaving the screen stops the microphone.
    .onDisappear { dictation.cancel() }
    #if DEBUG
      .task { await typeDraft() }
    #endif
  }
}
