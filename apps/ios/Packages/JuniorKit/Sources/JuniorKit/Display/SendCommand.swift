import Foundation

/// Whether a transcriber result is only the spoken command to send, such as
/// "Send." or "send it", and not words to send.
public func isSendCommand(_ heard: String) -> Bool {
  let words = heard.lowercased().split { !$0.isLetter }
  return words == ["send"] || words == ["send", "it"]
}
