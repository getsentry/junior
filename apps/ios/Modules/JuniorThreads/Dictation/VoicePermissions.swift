import AVFoundation

/// The Microphone permission that dictation needs. Speech recognition runs
/// on the device, so it needs no permission of its own.
enum VoicePermissions {
  /// iOS has not asked yet.
  static var undetermined: Bool { AVAudioApplication.shared.recordPermission == .undetermined }

  /// Ask, or read the answer already given. True when it is allowed.
  static func request() async -> Bool { await AVAudioApplication.requestRecordPermission() }
}
