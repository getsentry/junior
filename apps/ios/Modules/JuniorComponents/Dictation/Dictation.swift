import AVFoundation
import JuniorKit
import OSLog
import Observation
import Speech

let dictationLog = Logger(subsystem: "io.sentry.junior", category: "dictation")

/// Dictation into a composer, on the device. While the person speaks, the
/// preview shows the settled words and the transcriber's current guess.
/// When they stop, the final transcript is polished, and the composer
/// reveals how it differs from the preview before it takes the text. A send
/// while it listens, by Send, "send", or the end of `autoSendCountdown`,
/// ends it, unless it is `locked`.
@MainActor @Observable
public final class Dictation {
  enum Phase: Equatable {
    case idle
    /// Asking for the microphone, or downloading the speech model.
    case preparing(downloading: Bool)
    case listening
    /// Recording ended. The final transcript and its polish are on the way.
    case finishing
    /// The final text replaces the preview.
    case revealing
  }

  private(set) var phase: Phase = .idle
  /// Words that the transcriber will not change, from the start.
  private var heardSettled = ""
  /// The transcriber's current guess for the words after `heardSettled`.
  private var tentative = ""
  /// Words at the start that the composer already took with `cut()`.
  private var cutWords = 0
  /// Input loudness, from 0 to 1.
  private(set) var level: Float = 0
  /// The final text, split by how it differs from the preview.
  private(set) var revisions: [DictationRun] = []
  /// The person brought the keyboard back to type while dictation listens.
  /// The dictation goes in at the cursor when it ends.
  var typing = false
  /// Why the last dictation stopped, for the person.
  var error: String?
  /// The person tapped Send after recording ended, so the composer sends
  /// the final text.
  private var sendsWhenDone = false
  /// Words that Send cut while dictation listens, polished, for the
  /// composer to send with `takeHeard()`.
  private(set) var heardToSend: String?
  /// Dictation stays on through sends, as a double tap on Shift locks
  /// capitals. Unlocked, a send ends it. Stopping it ends the lock.
  var locked = false
  /// A Send while listening is cutting and polishing its words.
  private var sendingHeard = false
  /// How many final results came in, so `settle()` sees a new one.
  private var finals = 0
  /// Seconds without new words before it sends the words heard by itself.
  /// Nil when it sends only on a tap or on "send".
  var autoSendAfter: TimeInterval?
  /// When the preview last changed.
  private var lastHeard = Date()

  private var session: Task<Void, Never>?
  private var results: Task<Void, Never>?
  private var countdownWatch: Task<Void, Never>?
  private var microphone: Microphone?
  private var analyzer: SpeechAnalyzer?
  private var locale = Locale.current

  public init() {}

  public var isActive: Bool { phase != .idle }

  /// Whether the composer can send `text` with the words dictation heard.
  public func canSend(_ text: String) -> Bool {
    (isActive ? text + preview : text).contains { !$0.isWhitespace }
  }

  /// The countdown to the next send by itself. It starts when the
  /// transcriber makes a phrase final with no newer guess, as it does at a
  /// pause, so it does not start again at each word. Nil while the person
  /// speaks or types, or when nothing waits to send.
  public var autoSendCountdown: ClosedRange<Date>? {
    guard let autoSendAfter, phase == .listening, !typing, !sendingHeard, tentative.isEmpty,
      preview.contains(where: { !$0.isWhitespace })
    else { return nil }
    return lastHeard...lastHeard.addingTimeInterval(autoSendAfter)
  }

  /// Words of `preview` that the transcriber will not change.
  var settled: String { droppingWords(cutWords, from: heardSettled) }

  /// What the person sees while they speak: the words after the last cut.
  var preview: String { droppingWords(cutWords, from: appendDictation(tentative, to: heardSettled)) }

  /// While it listens, hands the preview to the composer, which keeps it as
  /// text, and starts the preview again after those words. The composer
  /// calls it when the person moves the cursor while they type. Returns
  /// whether it cut.
  func cut() -> Bool {
    guard phase == .listening, !preview.isEmpty else { return false }
    cutWords += wordCount(preview)
    return true
  }

  public func start() {
    guard phase == .idle else { return }
    error = nil
    phase = .preparing(downloading: false)
    session = Task { await listen() }
  }

  /// Stops recording and starts the final transcript. Before recording
  /// starts, it cancels.
  public func finish() {
    switch phase {
    case .preparing: cancel()
    case .listening:
      phase = .finishing
      level = 0
      let shown = preview
      session = Task { await wrapUp(shown: shown) }
    case .idle, .finishing, .revealing: break
    }
  }

  /// Sends what the person dictated. Locked, it hands the words heard so
  /// far to the composer and keeps listening, so the person can dictate and
  /// send with no gap. Otherwise the composer sends the final text when it
  /// takes it, and dictation ends.
  public func finishAndSend() {
    guard isActive else { return }
    if phase == .listening { return sendWhileListening() }
    sendsWhenDone = true
    finish()
  }

  /// The words that the last Send cut, once. Nil when none wait.
  func takeHeard() -> String? {
    defer { heardToSend = nil }
    return heardToSend
  }

  /// Drops the dictation and its text.
  func cancel() {
    session?.cancel()
    results?.cancel()
    countdownWatch?.cancel()
    microphone?.stop()
    if let analyzer { Task { await analyzer.cancelAndFinishNow() } }
    reset()
  }

  /// Ends the reveal. Returns the final text for the composer, and whether
  /// the composer sends it.
  func take() -> (text: String, send: Bool) {
    let taken = (text: revisions.map(\.text).joined(), send: sendsWhenDone)
    reset()
    return taken
  }

  private func listen() async {
    do {
      guard await AVAudioApplication.requestRecordPermission() else {
        return fail("Junior can't use the microphone. Allow it in Settings.")
      }
      guard let transcriber = await Transcriber.make() else {
        return fail("Dictation isn't available in your language.")
      }
      if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber.module]) {
        try Task.checkCancellation()
        phase = .preparing(downloading: true)
        try await request.downloadAndInstall()
      }
      guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber.module]) else {
        return fail("Dictation isn't available on this device.")
      }
      try Task.checkCancellation()
      let analyzer = SpeechAnalyzer(modules: [transcriber.module])
      let microphone = Microphone()
      self.analyzer = analyzer
      self.microphone = microphone
      try await microphone.activate()
      try Task.checkCancellation()
      let inputs = try microphone.start(in: format) { [weak self] level in
        Task { @MainActor [weak self] in self?.level = level }
      }
      try await analyzer.start(inputSequence: inputs)
      try Task.checkCancellation()
      locale = transcriber.locale
      phase = .listening
      lastHeard = Date()
      results = Task { await consume(transcriber) }
      countdownWatch = Task { await watchCountdown() }
    } catch is CancellationError {
    } catch {
      fail("Dictation stopped. Try again.", error)
    }
  }

  private func consume(_ transcriber: Transcriber) async {
    do {
      switch transcriber {
      case .speech(let module, _):
        for try await result in module.results { apply(String(result.text.characters), isFinal: result.isFinal) }
      case .dictation(let module, _):
        for try await result in module.results { apply(String(result.text.characters), isFinal: result.isFinal) }
      }
    } catch is CancellationError {
    } catch {
      if phase == .listening { fail("Dictation stopped. Try again.", error) }
    }
  }

  private func apply(_ text: String, isFinal: Bool) {
    let before = preview
    defer { if preview != before { lastHeard = Date() } }
    if isFinal {
      finals += 1
      // "Send" on its own is the command, not words to send.
      if isSendCommand(text) {
        tentative = ""
        return sendWhileListening()
      }
      heardSettled = appendDictation(text, to: heardSettled)
      tentative = ""
    } else {
      tentative = text
    }
  }

  /// Sends the words heard when `autoSendCountdown` ends.
  private func watchCountdown() async {
    while phase == .listening {
      do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
      if let countdown = autoSendCountdown, Date() >= countdown.upperBound { sendWhileListening() }
    }
  }

  /// A send by Send, "send", or the countdown while it listens.
  private func sendWhileListening() {
    if locked { return sendHeard() }
    sendsWhenDone = true
    finish()
  }

  /// Cuts the settled words after the last cut, polishes them, and puts
  /// them in `heardToSend`. The words after them stay in the preview.
  private func sendHeard() {
    guard !sendingHeard else { return }
    sendingHeard = true
    Task {
      defer { sendingHeard = false }
      await settle()
      guard phase == .listening else { return }
      let heard = settled.trimmingCharacters(in: .whitespacesAndNewlines)
      // A cut while typing can take guesses past the settled words.
      cutWords = max(cutWords, wordCount(heardSettled))
      let final = heard.isEmpty ? "" : await polish(heard, locale: locale)
      // A cancel drops the words. A stop during the polish still sends them.
      guard isActive else { return }
      heardToSend = final
    }
  }

  /// Makes the transcriber's current guess final, without the end of the
  /// input, and waits up to a second for that result. Then the words that
  /// Send cuts do not change after the cut.
  private func settle() async {
    guard !tentative.isEmpty, let analyzer else { return }
    let before = finals
    do {
      try await analyzer.finalize(through: nil)
    } catch {
      dictationLog.error("Finalize failed: \(error.localizedDescription, privacy: .public)")
      return
    }
    let deadline = ContinuousClock.now + .seconds(1)
    while finals == before, phase == .listening, ContinuousClock.now < deadline {
      try? await Task.sleep(for: .milliseconds(20))
    }
  }

  /// `shown` is the preview when the person stopped.
  private func wrapUp(shown: String) async {
    microphone?.stop()
    do {
      try await analyzer?.finalizeAndFinishThroughEndOfInput()
    } catch {
      dictationLog.error("Finalize failed: \(error.localizedDescription, privacy: .public)")
    }
    await results?.value
    let transcript = preview.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !Task.isCancelled else { return }
    // With nothing heard, a send still sends the text the person typed.
    guard !transcript.isEmpty || sendsWhenDone else { return reset() }
    let final = transcript.isEmpty ? "" : await polish(transcript, locale: locale)
    guard !Task.isCancelled else { return }
    revisions = final.isEmpty ? [] : dictationRevisions(from: shown, to: final)
    phase = .revealing
  }

  /// Stops with `message`. A canceled task does nothing, since a new
  /// dictation may have started.
  private func fail(_ message: String, _ cause: (any Error)? = nil) {
    guard !Task.isCancelled else { return }
    if let cause { dictationLog.error("Dictation failed: \(cause.localizedDescription, privacy: .public)") }
    cancel()
    error = message
  }

  private func reset() {
    phase = .idle
    heardSettled = ""
    tentative = ""
    cutWords = 0
    level = 0
    revisions = []
    sendsWhenDone = false
    heardToSend = nil
    locked = false
    typing = false
    session = nil
    results = nil
    countdownWatch = nil
    microphone = nil
    analyzer = nil
  }
}

#if DEBUG
  extension Dictation {
    /// Dictation that heard these words, for previews. It uses no microphone.
    public static func listening(settled: String, guess: String) -> Dictation {
      let dictation = Dictation()
      dictation.phase = .listening
      dictation.heardSettled = settled
      dictation.tentative = guess
      return dictation
    }
  }
#endif

/// The best transcriber for the person's language on this device.
/// `SpeechTranscriber` needs newer hardware; `DictationTranscriber` is the
/// system dictation model.
enum Transcriber {
  case speech(SpeechTranscriber, Locale)
  case dictation(DictationTranscriber, Locale)

  static func make() async -> Transcriber? {
    if SpeechTranscriber.isAvailable, let locale = await SpeechTranscriber.supportedLocale(equivalentTo: .current) {
      return .speech(SpeechTranscriber(locale: locale, preset: .progressiveTranscription), locale)
    }
    if let locale = await DictationTranscriber.supportedLocale(equivalentTo: .current) {
      return .dictation(DictationTranscriber(locale: locale, preset: .progressiveLongDictation), locale)
    }
    return nil
  }

  var module: any SpeechModule {
    switch self {
    case .speech(let module, _): module
    case .dictation(let module, _): module
    }
  }

  var locale: Locale {
    switch self {
    case .speech(_, let locale), .dictation(_, let locale): locale
    }
  }
}
