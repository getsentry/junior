import JuniorKit
import SwiftUI
import UIKit

/// The composer's text view. The software keyboard's Return inserts a newline;
/// the send button sends. With `onSubmit`, Return on a hardware keyboard sends
/// and Shift-Return inserts a newline.
///
/// A SwiftUI `TextField` with a vertical axis cannot do this: it cannot tell
/// Shift-Return from Return on a hardware keyboard.
///
/// While `dictating` is set, the view shows it faint at the cursor, spaced as
/// the final text will be. It is in the text storage but not in `text` or
/// `selection`, and the person types before it. When they move the cursor,
/// `cutDictation` can keep the run where it is, as text, and a new run
/// starts at the cursor. Otherwise the run moves with the cursor.
struct MessageTextView: UIViewRepresentable {
  @Binding var text: String
  /// The cursor or selection, in UTF-16 units.
  @Binding var selection: NSRange
  @Binding var focused: Bool
  /// Shown in place of the software keyboard, at its height, while the view
  /// has focus. While set, edits and cursor moves do nothing.
  var keyboardReplacement: AnyView?
  /// What dictation hears while the person types.
  var dictating: String?
  /// Called when the cursor leaves the run. Returns whether the run stays as
  /// text.
  var cutDictation: () -> Bool = { false }
  let placeholder: String
  let onSubmit: (() -> Void)?
  var onPasteImages: (([UIImage]) -> Void)?
  var size = ComposerSize.fitting

  /// 16pt Inter with the dashboard's `leading-relaxed` (1.625) line height.
  /// Computed so it follows Dynamic Type.
  private static var font: UIFont { Typography.uiFont(.sans, .base, weight: .regular) }
  static var lineHeight: CGFloat { (font.pointSize * 1.625).rounded() }
  /// Lines a collapsed composer shows before it scrolls.
  static let collapsedLines: CGFloat = 4

  /// The height `text` takes at `width`, as this view lays it out.
  static func height(of text: String, width: CGFloat) -> CGFloat {
    let bounds = NSAttributedString(string: text, attributes: attributes).boundingRect(
      with: CGSize(width: width, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin], context: nil)
    return max(bounds.height.rounded(.up), lineHeight)
  }

  /// Marks the dictation run in the text storage.
  static let dictationKey = NSAttributedString.Key("junior.dictation")

  private static var dictationAttributes: [NSAttributedString.Key: Any] {
    attributes.merging([.foregroundColor: UIColor(Tokens.textFaint), dictationKey: true]) { $1 }
  }

  private static var attributes: [NSAttributedString.Key: Any] {
    let font = font
    let paragraph = NSMutableParagraphStyle()
    paragraph.minimumLineHeight = lineHeight
    paragraph.maximumLineHeight = lineHeight
    return [
      .font: font,
      .foregroundColor: UIColor(Tokens.text),
      .paragraphStyle: paragraph,
      // Center the glyphs in the line, as CSS does; UIKit puts the extra
      // height above them.
      .baselineOffset: (lineHeight - font.lineHeight) / 4,
    ]
  }

  func makeUIView(context: Context) -> ComposerTextView {
    let view = ComposerTextView()
    view.delegate = context.coordinator
    view.backgroundColor = .clear
    view.textContainerInset = .zero
    view.textContainer.lineFragmentPadding = 0
    view.font = Self.font
    view.adjustsFontForContentSizeCategory = true
    view.onSubmit = onSubmit
    view.onPasteImages = onPasteImages
    view.tintColor = UIColor(Tokens.accent)
    view.typingAttributes = Self.attributes
    // The text carries its own font, so `adjustsFontForContentSizeCategory`
    // does not resize it, and `updateUIView` restyles it only when the text
    // changes.
    view.registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) {
      (view: ComposerTextView, _: UITraitCollection) in
      let attributes = MessageTextView.attributes
      // Attributes only: the text, the selection, and IME marked text stay.
      let dictation = view.dictationRange
      view.textStorage.setAttributes(attributes, range: NSRange(location: 0, length: view.textStorage.length))
      if let dictation { view.textStorage.setAttributes(MessageTextView.dictationAttributes, range: dictation) }
      view.typingAttributes = attributes
    }
    view.accessibilityLabel = placeholder
    view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    return view
  }

  func updateUIView(_ view: ComposerTextView, context: Context) {
    context.coordinator.parent = self
    view.onSubmit = onSubmit
    view.onPasteImages = onPasteImages
    view.accessibilityLabel = placeholder
    // Changes made here are not the person's, so the delegate ignores them.
    context.coordinator.updating = true
    defer { context.coordinator.updating = false }
    if view.draft != text {
      // Drops the dictation run too; `layDictation` puts it back.
      view.attributedText = NSAttributedString(string: text, attributes: Self.attributes)
      view.typingAttributes = Self.attributes
    }
    context.coordinator.replaceKeyboard(in: view, with: keyboardReplacement)
    // A selection from before the text changed, such as after a send, can
    // fall outside it.
    let valid = NSMaxRange(selection) <= (text as NSString).length
    context.coordinator.layDictation(in: view, selection: valid ? selection : nil)
    // After the update: changing the first responder during one warns.
    if focused != view.isFirstResponder {
      let coordinator = context.coordinator
      Task { @MainActor in
        // Read the binding again: this update can run inside
        // `becomeFirstResponder`, such as for the selection that a tap sets,
        // before `textViewDidBeginEditing` sets `focused`.
        let focus = coordinator.parent.focused
        guard focus != view.isFirstResponder else { return }
        if focus { view.becomeFirstResponder() } else { view.resignFirstResponder() }
      }
    }
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView view: ComposerTextView, context: Context) -> CGSize? {
    guard let width = proposal.width, width.isFinite else { return nil }
    let fitting = view.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
    let lineHeight = Self.lineHeight
    let proposed = proposal.height.flatMap { $0.isFinite ? max($0, lineHeight) : nil }
    let natural = max(fitting, lineHeight)
    let height =
      switch size {
      case .expanded: proposed ?? natural
      case .collapsed: min(natural, lineHeight * Self.collapsedLines, proposed ?? natural)
      case .fitting, .grown: min(natural, proposed ?? natural)
      }
    return CGSize(width: width, height: height)
  }

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  @MainActor
  final class Coordinator: NSObject, UITextViewDelegate {
    var parent: MessageTextView
    var updating = false
    private var replacement: UIHostingController<AnyView>?
    private var keyboardHeight: CGFloat = 0

    var editable: Bool { parent.keyboardReplacement == nil }

    init(_ parent: MessageTextView) {
      self.parent = parent
      super.init()
      NotificationCenter.default.addObserver(
        self, selector: #selector(keyboardWillShow), name: UIResponder.keyboardWillShowNotification, object: nil)
    }

    @objc private func keyboardWillShow(_ notification: Notification) {
      guard replacement == nil,
        let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
      else { return }
      keyboardHeight = frame.height
    }

    /// Swaps the keyboard for `content`, or back to the keyboard when nil.
    /// Only a shown keyboard is swapped, so the layout does not move.
    func replaceKeyboard(in view: UITextView, with content: AnyView?) {
      if let content {
        if let replacement { return replacement.rootView = content }
        guard view.isFirstResponder, keyboardHeight > 0 else { return }
        let host = UIHostingController(rootView: content)
        host.view.backgroundColor = .clear
        let input = UIInputView(
          frame: CGRect(x: 0, y: 0, width: view.bounds.width, height: keyboardHeight), inputViewStyle: .keyboard)
        host.view.frame = input.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        input.addSubview(host.view)
        replacement = host
        view.inputView = input
        view.reloadInputViews()
      } else if replacement != nil {
        replacement = nil
        view.inputView = nil
        view.reloadInputViews()
      }
    }

    /// Puts `parent.dictating` at the cursor, spaced for the text around
    /// it, or takes it out. With `selection`, it also sets the selection,
    /// which excludes the run.
    func layDictation(in view: ComposerTextView, selection: NSRange? = nil) {
      // An edit here would commit or break an IME's marked text.
      guard view.markedTextRange == nil else { return }
      let old = view.dictationRange
      let draft = view.draft
      let target = selection ?? view.draftRange(of: view.selectedRange)
      let gap = parent.dictating.map { DictationSlot(text: draft, selection: target).gap(for: $0) } ?? ""
      let at = NSMaxRange(target)
      let shown = old.map { (view.text as NSString).substring(with: $0) } ?? ""
      if (old?.location ?? at) == at, shown == gap {
        if view.selectedRange != target { set(target, in: view) }
        return
      }
      updating = true
      defer { updating = false }
      let storage = view.textStorage
      storage.beginEditing()
      if let old { storage.deleteCharacters(in: old) }
      if !gap.isEmpty {
        storage.insert(NSAttributedString(string: gap, attributes: MessageTextView.dictationAttributes), at: at)
      }
      storage.endEditing()
      view.selectedRange = target
      view.typingAttributes = MessageTextView.attributes
      // Undo steps hold ranges from before the run moved.
      view.undoManager?.removeAllActions()
      view.invalidateIntrinsicContentSize()
    }

    private func set(_ selection: NSRange, in view: UITextView) {
      updating = true
      defer { updating = false }
      view.selectedRange = selection
    }

    func textViewDidChange(_ textView: UITextView) {
      guard let view = textView as? ComposerTextView else { return }
      let draft = view.draft
      if parent.text != draft { parent.text = draft }
      // The spaces around the run depend on the text next to it.
      layDictation(in: view)
      // A text view that scrolls does not report its new size itself.
      textView.invalidateIntrinsicContentSize()
    }

    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
      guard editable else { return false }
      // The cursor stays before the run, so only a selection can reach it.
      if let run = (textView as? ComposerTextView)?.dictationRange, NSIntersectionRange(range, run).length > 0 {
        return false
      }
      // At the start of the text, UIKit takes the attributes of the run after
      // the cursor.
      textView.typingAttributes = MessageTextView.attributes
      return true
    }

    func textViewDidChangeSelection(_ textView: UITextView) {
      // While not editable, the binding keeps the dictation's insertion point.
      guard !updating, editable, let view = textView as? ComposerTextView else { return }
      // Before the binding changes: its update would move the run first.
      if let run = view.dictationRange, NSMaxRange(view.selectedRange) != run.location, parent.cutDictation() {
        keep(run, in: view)
      }
      let selection = view.draftRange(of: view.selectedRange)
      // The update moves the run to the cursor, or starts a new one there.
      guard parent.selection == selection else { return parent.selection = selection }
      // With no update, such as for a tap in the run, move it here. Not during
      // this callback: UIKit is still applying the selection.
      if let run = view.dictationRange, NSMaxRange(view.selectedRange) != run.location {
        Task { @MainActor in self.layDictation(in: view, selection: selection) }
      }
    }

    /// Makes the run text in place. Attributes only, so it is safe while
    /// UIKit applies a selection. The next update starts a new run at the
    /// cursor.
    private func keep(_ run: NSRange, in view: ComposerTextView) {
      view.textStorage.setAttributes(MessageTextView.attributes, range: run)
      view.typingAttributes = MessageTextView.attributes
      view.undoManager?.removeAllActions()
      parent.text = view.draft
    }

    func textViewDidBeginEditing(_ textView: UITextView) {
      if !parent.focused { parent.focused = true }
    }

    func textViewDidEndEditing(_ textView: UITextView) {
      if parent.focused { parent.focused = false }
    }
  }
}
