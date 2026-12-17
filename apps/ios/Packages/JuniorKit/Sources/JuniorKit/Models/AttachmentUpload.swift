import Foundation

/// One file that a message attaches.
public struct AttachmentFile: Sendable, Equatable {
  public var data: Data
  public var filename: String
  public var contentType: ContentType

  public init(data: Data, filename: String, contentType: ContentType) {
    self.data = data
    self.filename = filename
    self.contentType = contentType
  }
}

/// `createAttachmentUpload`: the upload id, and the signed storage request
/// that writes the bytes.
struct AttachmentUpload: Decodable, Sendable {
  struct Target: Decodable, Sendable {
    var headers: [String: String]
    var method: String
    var url: URL
  }

  var uploadId: UploadID
  var target: Target
}
