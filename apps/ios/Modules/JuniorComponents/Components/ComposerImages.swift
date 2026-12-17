import JuniorKit
import PhotosUI
import SwiftUI
import UIKit

/// An image pasted into a composer or picked from Photos. It uploads as a
/// JPEG when the message sends.
public struct ComposerImage: Identifiable {
  /// Most files on one message, as `MAX_INPUT_ATTACHMENTS` on the server.
  static let limit = 10

  public let id = ComposerImageID(UUID())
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

  /// `images` with the `added` ones after them, up to `limit`.
  public static func adding(_ added: [UIImage], to images: [ComposerImage]) -> [ComposerImage] {
    Array((images + added.compactMap(ComposerImage.init)).prefix(limit))
  }
}

/// The composer's attach button (the dashboard's "Attach files"). It opens
/// Photos and adds the picked images, in pick order, up to
/// `ComposerImage.limit`.
public struct ComposerPhotoButton: View {
  @Binding var images: [ComposerImage]
  var disabled: Bool
  @State private var picking = false
  @State private var picked: [PhotosPickerItem] = []
  @State private var failed = false

  public init(images: Binding<[ComposerImage]>, disabled: Bool = false) {
    self._images = images
    self.disabled = disabled
  }

  private var remaining: Int { ComposerImage.limit - images.count }

  public var body: some View {
    // A Button with `.photosPicker`, not `PhotosPicker`: its label closure
    // is nonisolated, so it cannot build main actor views.
    Button {
      picking = true
    } label: {
      Icon("paperclip", size: 16)
        .foregroundStyle(Tokens.textMuted)
        .frame(width: 36, height: 36)
        .hitArea()
    }
    .buttonStyle(.plain)
    .photosPicker(
      isPresented: $picking, selection: $picked, maxSelectionCount: max(remaining, 1), selectionBehavior: .ordered,
      matching: .images)
    .disabled(disabled || remaining <= 0)
    .accessibilityLabel("Attach photos")
    .accessibilityIdentifier("composer-attach")
    .onChange(of: picked) { _, items in
      guard !items.isEmpty else { return }
      // Cleared, so the next pick starts with nothing selected.
      picked = []
      Task { await add(items) }
    }
    .alert("Photos failed to load", isPresented: $failed) {}
  }

  private func add(_ items: [PhotosPickerItem]) async {
    var loaded: [UIImage] = []
    for item in items {
      // Photos stored only in iCloud download here, and can fail.
      if let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) {
        loaded.append(image)
      } else {
        failed = true
      }
    }
    images = ComposerImage.adding(loaded, to: images)
  }
}

/// The composer's images above the message field (`ComposerFiles.tsx`), in one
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

public enum ComposerImageIDTag {}
public typealias ComposerImageID = Tagged<ComposerImageIDTag, UUID>
