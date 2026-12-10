import SwiftUI
import UIKit

/// Takes Return and Shift-Return from a hardware keyboard with key commands,
/// before the text system inserts a newline. The software keyboard's Return
/// has no key event, so it inserts a newline.
final class ComposerTextView: UITextView {
  var onSubmit: (() -> Void)?

  // Here and not in `sizeThatFits`: SwiftUI also calls that with trial
  // sizes, and a trial too short for the text would turn scrolling on.
  override func layoutSubviews() {
    super.layoutSubviews()
    let fitting = sizeThatFits(CGSize(width: bounds.width, height: .greatestFiniteMagnitude)).height
    let scrolls = fitting > bounds.height + 0.5
    if isScrollEnabled != scrolls { isScrollEnabled = scrolls }
  }

  @objc private func insertLineBreak() { insertText("\n") }

  override var keyCommands: [UIKeyCommand]? {
    // While an IME has marked text, Return commits it.
    guard onSubmit != nil, markedTextRange == nil else { return super.keyCommands }
    let commands = [
      UIKeyCommand(title: "Send", action: #selector(submit), input: "\r"),
      UIKeyCommand(title: "New Line", action: #selector(insertLineBreak), input: "\r", modifierFlags: .shift),
    ]
    for command in commands { command.wantsPriorityOverSystemBehavior = true }
    return commands + (super.keyCommands ?? [])
  }

  @objc private func submit() { onSubmit?() }
}
