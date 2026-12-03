import Foundation

/// A chat message or a run of consecutive Event messages in the transcript.
public enum TranscriptRow: Identifiable {
  case message(MCPMessage)
  case eventRun([MCPMessage])

  public var id: Int {
    switch self {
    case .message(let message): message.seq
    case .eventRun(let messages): messages[0].seq
    }
  }
}
