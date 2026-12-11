import Foundation

private let noWords: Set<String> = ["no", "nope", "nah", "don't", "dont", "cancel", "wait", "stop", "not"]
private let yesWords: Set<String> = ["yes", "yeah", "yep", "yup", "sure", "send", "ok", "okay", "go"]

/// The answer in what a person said to "Send it?": true to send, false not
/// to, nil when it holds neither. A no word wins, so "don't send" is a no.
public func sendAnswer(in heard: String) -> Bool? {
  let words = heard.lowercased()
    .split { !$0.isLetter && $0 != "'" && $0 != "’" }
    .map { $0.replacingOccurrences(of: "’", with: "'") }
  if words.contains(where: noWords.contains) { return false }
  if words.contains(where: yesWords.contains) { return true }
  return nil
}
