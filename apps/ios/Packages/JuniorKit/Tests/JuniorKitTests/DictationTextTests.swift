import Foundation
import Testing

@testable import JuniorKit

@Suite struct DictationTextTests {
  @Test func appendsWithOneSpace() {
    #expect(appendDictation("deploy it", to: "") == "deploy it")
    #expect(appendDictation("deploy it", to: "Please") == "Please deploy it")
    #expect(appendDictation("deploy it", to: "Please\n") == "Please\ndeploy it")
    #expect(appendDictation(" deploy it", to: "Please") == "Please deploy it")
    #expect(appendDictation("", to: "Please") == "Please")
  }

  @Test func removesOnlyTheSentText() {
    #expect(removingSent("Deploy it", from: "Deploy it") == "")
    #expect(removingSent("Deploy it", from: " Deploy it and check") == "and check")
    #expect(removingSent("Deploy it", from: "Deploy now") == "Deploy now")
  }

  @Test func fillsTheCursorOrSelection() {
    func fill(_ text: String, _ location: Int, _ length: Int, _ dictated: String) -> (String, Int) {
      let slot = DictationSlot(text: text, selection: NSRange(location: location, length: length))
      let filled = slot.filled(with: dictated)
      return (filled.text, filled.cursor)
    }
    #expect(fill("Please the deploy", 7, 0, "check") == ("Please check the deploy", 12))
    #expect(fill("Please restart the pod", 7, 7, "drain") == ("Please drain the pod", 12))
    #expect(fill("Ship it.", 7, 0, "now") == ("Ship it now.", 11))
    #expect(fill("Hello", 0, 0, "Well") == ("Well Hello", 4))
    #expect(fill("Hi", 10, 0, "there") == ("Hi there", 8))
    #expect(fill("Hi 👋", 5, 0, "there") == ("Hi 👋 there", 11))
  }

  @Test func dropsLeadingWords() {
    #expect(droppingWords(0, from: " deploy it now") == " deploy it now")
    #expect(droppingWords(1, from: "deploy it now") == "it now")
    #expect(droppingWords(2, from: "deploy  it\nnow") == "now")
    #expect(droppingWords(5, from: "deploy it") == "")
    #expect(wordCount(" deploy  it\n") == 2)
  }

  @Test func gapIsWhatFillingAdds() {
    func gap(_ text: String, _ location: Int, _ dictated: String) -> String {
      let slot = DictationSlot(text: text, selection: NSRange(location: location, length: 0))
      #expect(slot.before + slot.gap(for: dictated) + slot.after == slot.filled(with: dictated).text)
      return slot.gap(for: dictated)
    }
    #expect(gap("Please the deploy", 7, "check") == "check ")
    #expect(gap("Please", 6, "check") == " check")
    #expect(gap("Ship it.", 7, "now") == " now")
    #expect(gap("Hi 👋", 5, "there") == " there")
    #expect(gap("", 0, "Listening…") == "Listening…")
  }

  @Test func unchangedTextHasNoRevisions() {
    let runs = dictationRevisions(from: "check the snuba deploy", to: "check the snuba deploy")
    #expect(runs == [DictationRun("check the snuba deploy", revised: false)])
  }

  @Test func marksOnlyChangedWords() {
    let runs = dictationRevisions(from: "um check the snooba deploy", to: "Check the Snuba deploy.")
    #expect(
      runs == [
        DictationRun("Check ", revised: true),
        DictationRun("the ", revised: false),
        DictationRun("Snuba deploy.", revised: true),
      ])
    #expect(runs.map(\.text).joined() == "Check the Snuba deploy.")
  }

  @Test func keepsWhitespaceAndNewlines() {
    let final = "  first line\nsecond  line "
    #expect(dictationRevisions(from: "", to: final).map(\.text).joined() == final)
  }

  @Test func acceptsOnlyAPolish() {
    #expect(isPolish("So check the deploy.", of: "um so check the deploy"))
    #expect(!isPolish("", of: "check the deploy"))
    #expect(!isPolish("I can't check the weather.", of: "what is the weather"))
    #expect(!isPolish("Deploy it. Respond using the following JSON format: {", of: "deploy it"))
  }

  @Test func measuresKeptWords() {
    #expect(keptWordShare(of: "", in: "anything") == 1)
    #expect(keptWordShare(of: "um so check the deploy", in: "So check the deploy.") == 0.8)
    #expect(keptWordShare(of: "what is the weather", in: "I can't check the weather.") == 0.5)
  }

  @Test func hearsTheSendCommand() {
    #expect(isSendCommand("Send."))
    #expect(isSendCommand("send it"))
    #expect(!isSendCommand("send the deploy log"))
    #expect(!isSendCommand(""))
  }
}
