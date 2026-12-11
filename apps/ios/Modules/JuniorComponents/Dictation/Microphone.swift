import AVFoundation
import Speech

/// Microphone audio in the speech analyzer's format. Not main-actor
/// isolated: the engine calls its tap on the audio thread. Its stored
/// properties are set before the tap starts and only read after.
final class Microphone: @unchecked Sendable {
  enum Failure: Error { case noInput, noConverter }

  /// Activating or deactivating the audio session blocks until the route
  /// changes, so it runs here and not on the main thread. One serial queue
  /// keeps a stop before the next start.
  private static let session = DispatchQueue(label: "Microphone.session")

  private let engine = AVAudioEngine()
  private var converter: AVAudioConverter?
  private var inputs: AsyncStream<AnalyzerInput>.Continuation?

  /// Starts the audio session for recording. Call it before `start`.
  /// `speaks` also lets the app speak through the speaker, as `SendPrompt` does.
  func activate(speaks: Bool = false) async throws {
    try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
      Self.session.async {
        do {
          let session = AVAudioSession.sharedInstance()
          if speaks {
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
          } else {
            try session.setCategory(.record, mode: .default)
          }
          try session.setActive(true, options: .notifyOthersOnDeactivation)
          done.resume()
        } catch {
          done.resume(throwing: error)
        }
      }
    }
  }

  /// Starts the engine. `level` gets the loudness of each buffer, from 0 to
  /// 1, on the audio thread.
  func start(
    in format: AVAudioFormat, level: @escaping @Sendable (Float) -> Void
  ) throws -> AsyncStream<AnalyzerInput> {
    let input = engine.inputNode
    let inputFormat = input.outputFormat(forBus: 0)
    guard inputFormat.channelCount > 0, inputFormat.sampleRate > 0 else { throw Failure.noInput }
    guard let converter = AVAudioConverter(from: inputFormat, to: format) else { throw Failure.noConverter }
    // No priming, so the output times match the input times.
    converter.primeMethod = .none
    self.converter = converter
    let (stream, inputs) = AsyncStream.makeStream(of: AnalyzerInput.self)
    self.inputs = inputs
    input.installTap(onBus: 0, bufferSize: 4096, format: inputFormat) { [self] buffer, _ in
      level(Self.loudness(of: buffer))
      if let converted = convert(buffer) { inputs.yield(AnalyzerInput(buffer: converted)) }
    }
    engine.prepare()
    try engine.start()
    return stream
  }

  /// Stops the engine and ends the input stream. Safe to call twice.
  func stop() {
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    inputs?.finish()
    inputs = nil
    Self.session.async {
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
  }

  private func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
    guard let converter else { return nil }
    let ratio = converter.outputFormat.sampleRate / converter.inputFormat.sampleRate
    let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up))
    guard let output = AVAudioPCMBuffer(pcmFormat: converter.outputFormat, frameCapacity: capacity) else { return nil }
    var supplied = false
    var error: NSError?
    let status = converter.convert(to: output, error: &error) { _, inputStatus in
      // One input buffer per call: hand it over once, then report no data.
      inputStatus.pointee = supplied ? .noDataNow : .haveData
      defer { supplied = true }
      return supplied ? nil : buffer
    }
    return status == .error ? nil : output
  }

  /// RMS loudness mapped from -50...0 dBFS to 0...1.
  private static func loudness(of buffer: AVAudioPCMBuffer) -> Float {
    guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
    let count = Int(buffer.frameLength)
    var sum: Float = 0
    for index in 0..<count { sum += samples[index] * samples[index] }
    let decibels = 20 * log10(max(sqrt(sum / Float(count)), 0.000_01))
    return min(max((decibels + 50) / 50, 0), 1)
  }
}
