import AVFoundation
import JuniorKit
import Observation
import Speech

/// How long `SendPrompt` listens for an answer.
private let answerWindow = Duration.seconds(5)

/// After Ask Junior stops on a pause, asks “Send it?” aloud and listens for
/// a yes or a no, as Siri does before it sends a text message.
@MainActor @Observable
final class SendPrompt {
  /// Asking, or listening for the answer.
  private(set) var asking = false

  @ObservationIgnored private var speaker: Speaker?
  @ObservationIgnored private var microphone: Microphone?
  @ObservationIgnored private var analyzer: SpeechAnalyzer?

  init() {}

  /// True when the person says yes. False on a no, on no answer, or when
  /// `cancel()` stops it.
  func ask() async -> Bool {
    guard !asking else { return false }
    asking = true
    defer { cancel() }
    do {
      let microphone = Microphone()
      self.microphone = microphone
      try await microphone.activate(speaks: true)
      guard asking else { return false }
      let speaker = Speaker()
      self.speaker = speaker
      await speaker.say("Send it?")
      guard asking, let transcriber = await Transcriber.make(),
        let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber.module]),
        asking
      else { return false }
      let analyzer = SpeechAnalyzer(modules: [transcriber.module])
      self.analyzer = analyzer
      let inputs = try microphone.start(in: format) { _ in }
      try await analyzer.start(inputSequence: inputs)
      guard asking else { return false }
      let timeout = Task { [weak self] in
        do { try await Task.sleep(for: answerWindow) } catch { return }
        self?.cancel()
      }
      defer { timeout.cancel() }
      return await answer(from: transcriber) ?? false
    } catch {
      dictationLog.error("Send prompt failed: \(error.localizedDescription, privacy: .public)")
      return false
    }
  }

  /// Stops asking and listening. Safe to call when it does not ask.
  func cancel() {
    guard asking else { return }
    asking = false
    speaker?.stop()
    microphone?.stop()
    if let analyzer { Task { await analyzer.cancelAndFinishNow() } }
    speaker = nil
    microphone = nil
    analyzer = nil
  }

  /// The first yes or no heard. Nil when the results end without one.
  private func answer(from transcriber: Transcriber) async -> Bool? {
    do {
      switch transcriber {
      case .speech(let module, _):
        for try await result in module.results {
          if let answer = sendAnswer(in: String(result.text.characters)) { return answer }
        }
      case .dictation(let module, _):
        for try await result in module.results {
          if let answer = sendAnswer(in: String(result.text.characters)) { return answer }
        }
      }
    } catch {}
    return nil
  }
}

/// Speaks one line and waits for it to end.
@MainActor
private final class Speaker: NSObject, AVSpeechSynthesizerDelegate {
  private let synthesizer = AVSpeechSynthesizer()
  private var done: CheckedContinuation<Void, Never>?

  override init() {
    super.init()
    synthesizer.delegate = self
  }

  func say(_ line: String) async {
    await withCheckedContinuation { done in
      self.done = done
      synthesizer.speak(AVSpeechUtterance(string: line))
    }
  }

  func stop() { synthesizer.stopSpeaking(at: .immediate) }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    Task { @MainActor in self.end() }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    Task { @MainActor in self.end() }
  }

  private func end() {
    done?.resume()
    done = nil
  }
}
