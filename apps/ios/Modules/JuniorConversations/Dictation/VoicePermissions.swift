import AVFoundation
import Speech

/// The Microphone and Speech Recognition permissions that dictation needs.
enum VoicePermissions {
  /// iOS has not asked for one of them yet.
  static var undetermined: Bool {
    SFSpeechRecognizer.authorizationStatus() == .notDetermined
      || AVAudioApplication.shared.recordPermission == .undetermined
  }

  /// Ask for both, or read the answers already given. True when both are allowed.
  static func request() async -> Bool {
    let speech = await withCheckedContinuation { continuation in
      SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
    }
    guard speech == .authorized else { return false }
    return await AVAudioApplication.requestRecordPermission()
  }
}
