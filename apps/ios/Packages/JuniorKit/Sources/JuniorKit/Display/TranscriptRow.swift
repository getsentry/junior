import Foundation

/// One transcript row: a message, or a run of Event messages.
public enum TranscriptRow: Identifiable, Hashable, Sendable {
  case message(MCPMessage)
  /// `count` Events, from the message at `seq` on.
  case events(seq: Int, count: Int)

  public var id: Int {
    switch self {
    case .message(let message): message.seq
    case .events(let seq, _): seq
    }
  }
}
