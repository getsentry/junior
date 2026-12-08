import AVFoundation
import Observation
import Speech

/// Live speech to text from the microphone, for a message said out loud.
/// It recognizes on the device when the device can.
@MainActor
@Observable
final class Dictation {
  private(set) var text = ""
  private(set) var listening = false
  private(set) var error: String?

  private let engine = AVAudioEngine()
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?

  func start() async {
    let authorized = await Self.authorize()
    // The sheet's task is cancelled when it closes during the prompts.
    guard !Task.isCancelled else { return }
    guard authorized else {
      error = "Allow Microphone and Speech Recognition for Junior in Settings."
      return
    }
    guard let recognizer = SFSpeechRecognizer(), recognizer.isAvailable else {
      error = "Speech recognition is not available now."
      return
    }
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.shouldReportPartialResults = true
    request.addsPunctuation = true
    request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
    let session = AVAudioSession.sharedInstance()
    var tapped = false
    do {
      try session.setCategory(.record, mode: .measurement, options: .duckOthers)
      try session.setActive(true, options: .notifyOthersOnDeactivation)
      Self.feed(engine.inputNode, into: request)
      tapped = true
      engine.prepare()
      try engine.start()
    } catch {
      // Removing a tap that is not there raises an Objective-C exception.
      if tapped { engine.inputNode.removeTap(onBus: 0) }
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
      self.error = "Could not start the microphone."
      return
    }
    self.request = request
    listening = true
    task = Self.recognize(request, with: recognizer) { [weak self] text, done, failed in
      Task { @MainActor [weak self] in self?.update(text, done: done, failed: failed) }
    }
  }

  /// Stop listening. The text so far stays.
  func stop() {
    guard listening else { return }
    listening = false
    engine.stop()
    engine.inputNode.removeTap(onBus: 0)
    request?.endAudio()
    request = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  func cancel() {
    stop()
    task?.cancel()
    task = nil
  }

  private func update(_ text: String?, done: Bool, failed: Bool) {
    guard listening else { return }
    if let text { self.text = text }
    if failed { error = "Could not hear that. Type the rest of your message." }
    if done { stop() }
  }

  private nonisolated static func authorize() async -> Bool {
    let speech = await withCheckedContinuation { continuation in
      SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
    }
    guard speech == .authorized else { return false }
    return await AVAudioApplication.requestRecordPermission()
  }

  // The tap and the result handler run off the main thread. Made here, out
  // of the main actor, they do not inherit its isolation, which Swift 6
  // would check at run time and trap on.
  private nonisolated static func feed(_ input: AVAudioInputNode, into request: SFSpeechAudioBufferRecognitionRequest) {
    nonisolated(unsafe) let request = request
    input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { buffer, _ in
      request.append(buffer)
    }
  }

  private nonisolated static func recognize(
    _ request: SFSpeechAudioBufferRecognitionRequest, with recognizer: SFSpeechRecognizer,
    onUpdate: @escaping @Sendable (String?, Bool, Bool) -> Void
  ) -> SFSpeechRecognitionTask {
    recognizer.recognitionTask(with: request) { result, error in
      onUpdate(result?.bestTranscription.formattedString, error != nil || result?.isFinal == true, error != nil)
    }
  }
}
