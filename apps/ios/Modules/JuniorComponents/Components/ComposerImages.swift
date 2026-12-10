import JuniorKit
import SwiftUI
import UIKit

/// An image pasted into a composer. It uploads as a JPEG when the message
/// sends.
public struct ComposerImage: Identifiable {
  /// Most files on one message, as `MAX_INPUT_ATTACHMENTS` on the server.
  static let limit = 10

  public let id = UUID()
  let preview: UIImage
  let data: Data

  private init?(_ image: UIImage) {
    guard let data = image.jpegData(compressionQuality: 0.85) else { return nil }
    self.preview = image
    self.data = data
  }

  /// The files of a message's images, in order.
  public static func files(_ images: [ComposerImage]) -> [AttachmentFile] {
    images.enumerated().map { index, image in
      AttachmentFile(data: image.data, filename: "image-\(index + 1).jpg", contentType: "image/jpeg")
    }
  }

  /// `images` with the `pasted` ones added, up to `limit`.
  public static func adding(_ pasted: [UIImage], to images: [ComposerImage]) -> [ComposerImage] {
    Array((images + pasted.compactMap(ComposerImage.init)).prefix(limit))
  }
}

/// The pasted images above the message field (`ComposerFiles.tsx`), in one
/// row that scrolls sideways. Each has a button that removes it.
public struct ComposerImageStrip: View {
  @Binding var images: [ComposerImage]
  var disabled: Bool

  public init(images: Binding<[ComposerImage]>, disabled: Bool = false) {
    self._images = images
    self.disabled = disabled
  }

  public var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        ForEach(Array(images.enumerated()), id: \.element.id) { index, image in
          Image(uiImage: image.preview)
            .resizable()
            .scaledToFit()
            .frame(width: 96, height: 80)
            .clipShape(RoundedRectangle(cornerRadius: 6))
            .padding(4)
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Tokens.border))
            .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 8))
            .contextMenu {
              Button("Remove", systemImage: "trash", role: .destructive) {
                images.removeAll { $0.id == image.id }
              }
              .disabled(disabled)
            } preview: {
              // The ideal size lets the menu scale the image to fit the screen.
              Image(uiImage: image.preview)
                .resizable()
                .scaledToFit()
                .frame(idealWidth: image.preview.size.width, idealHeight: image.preview.size.height)
            }
            .overlay(alignment: .topTrailing) {
              Button {
                images.removeAll { $0.id == image.id }
              } label: {
                Icon("x", size: 14)
                  .foregroundStyle(Tokens.text)
                  .frame(width: 28, height: 28)
                  .background(Tokens.surfaceRaised, in: Circle())
                  .overlay(Circle().strokeBorder(Tokens.border))
              }
              .buttonStyle(.plain)
              .disabled(disabled)
              .accessibilityLabel("Remove image \(index + 1)")
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Image \(index + 1)")
        }
      }
      .padding(.horizontal, 12)
      .padding(.top, 12)
    }
    .scrollIndicators(.hidden)
  }
}
