import SwiftUI
import UIKit

/// Takes Return and Shift-Return from a hardware keyboard with key commands,
/// before the text system inserts a newline. The software keyboard's Return
/// has no key event, so it inserts a newline.
final class ComposerTextView: UITextView {
  var onSubmit: (() -> Void)?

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
