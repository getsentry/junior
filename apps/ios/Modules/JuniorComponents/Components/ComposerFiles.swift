import JuniorKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// A file in a composer: an image that was pasted, picked, or taken with the
/// camera, which uploads as a JPEG, or a file from Files, which uploads as it
/// is.
public struct ComposerFile: Identifiable {
  /// Most files on one message, as `MAX_INPUT_ATTACHMENTS` on the server.
  static let limit = 10
  /// Largest file, as `MAX_ATTACHMENT_BYTES` on the server.
  static let maxBytes = 250 * 1024 * 1024

  public let id = UUID()
  /// The file's own name. Images have none; they are named at send.
  let name: String?
  let contentType: String
  let data: Data
  let preview: UIImage?

  init?(image: UIImage) {
    guard let data = image.jpegData(compressionQuality: 0.85) else { return nil }
    self.name = nil
    self.contentType = "image/jpeg"
    self.data = data
    self.preview = image
  }

  /// A file that Files picked. Throws when it does not read.
  init(contentsOf url: URL) throws {
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    if let bytes = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, bytes > Self.maxBytes {
      throw ComposerFileError.tooLarge(url.lastPathComponent)
    }
    let type = UTType(filenameExtension: url.pathExtension)
    self.name = url.lastPathComponent
    self.contentType = type?.preferredMIMEType ?? "application/octet-stream"
    self.data = try Data(contentsOf: url)
    self.preview = type?.conforms(to: .image) == true ? UIImage(data: data) : nil
  }

  /// The files of a message, in order.
  public static func files(_ files: [ComposerFile]) -> [AttachmentFile] {
    files.enumerated().map { index, file in
      AttachmentFile(data: file.data, filename: file.name ?? "image-\(index + 1).jpg", contentType: file.contentType)
    }
  }

  /// `files` with the `added` ones after them, up to `limit`.
  public static func adding(_ added: [ComposerFile], to files: [ComposerFile]) -> [ComposerFile] {
    Array((files + added).prefix(limit))
  }

  /// `files` with the pasted `images` after them, up to `limit`.
  public static func adding(_ images: [UIImage], to files: [ComposerFile]) -> [ComposerFile] {
    adding(images.compactMap(ComposerFile.init(image:)), to: files)
  }
}

enum ComposerFileError: LocalizedError {
  case tooLarge(String)

  var errorDescription: String? {
    switch self {
    case .tooLarge(let name): "\(name) is larger than 250 MB."
    }
  }
}

/// The files above the message field (`ComposerFiles.tsx`), in one row that
/// scrolls sideways. Each has a button that removes it.
public struct ComposerFileStrip: View {
  @Binding var files: [ComposerFile]
  var disabled: Bool

  public init(files: Binding<[ComposerFile]>, disabled: Bool = false) {
    self._files = files
    self.disabled = disabled
  }

  public var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        ForEach(Array(files.enumerated()), id: \.element.id) { index, file in
          let label = file.name ?? "Image \(index + 1)"
          tile(file)
            .frame(width: 96, height: 80)
            .clipShape(RoundedRectangle(cornerRadius: 6))
            .padding(4)
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Tokens.border))
            .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 8))
            .contextMenu {
              Button("Remove", systemImage: "trash", role: .destructive) {
                files.removeAll { $0.id == file.id }
              }
              .disabled(disabled)
            } preview: {
              if let preview = file.preview {
                // The ideal size lets the menu scale the image to fit the screen.
                Image(uiImage: preview)
                  .resizable()
                  .scaledToFit()
                  .frame(idealWidth: preview.size.width, idealHeight: preview.size.height)
              } else {
                tile(file).frame(width: 192, height: 160)
              }
            }
            .overlay(alignment: .topTrailing) {
              Button {
                files.removeAll { $0.id == file.id }
              } label: {
                Icon("x", size: 14)
                  .foregroundStyle(Tokens.text)
                  .frame(width: 28, height: 28)
                  .background(Tokens.surfaceRaised, in: Circle())
                  .overlay(Circle().strokeBorder(Tokens.border))
              }
              .buttonStyle(.plain)
              .disabled(disabled)
              .accessibilityLabel("Remove \(label)")
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(label)
        }
      }
      .padding(.horizontal, 12)
      .padding(.top, 12)
    }
    .scrollIndicators(.hidden)
  }

  @ViewBuilder private func tile(_ file: ComposerFile) -> some View {
    if let preview = file.preview {
      Image(uiImage: preview).resizable().scaledToFit()
    } else {
      VStack(spacing: 6) {
        Icon("file-text", size: 20)
        Text(file.name ?? "")
          .type(.xs)
          .lineLimit(2)
          .multilineTextAlignment(.center)
      }
      .foregroundStyle(Tokens.textMuted)
      .padding(8)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Tokens.surfacePanel)
    }
  }
}
