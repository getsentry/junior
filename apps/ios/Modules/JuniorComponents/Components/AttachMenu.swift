import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// The composer's plus button. Its menu adds photos from the library, a photo
/// from the camera, or files from Files to `files`, up to
/// `ComposerFile.limit`.
public struct AttachMenu: View {
  @Binding var files: [ComposerFile]
  var disabled: Bool
  @State private var picksPhotos = false
  @State private var takesPhoto = false
  @State private var picksFiles = false
  @State private var photos: [PhotosPickerItem] = []
  @State private var error: String?

  public init(files: Binding<[ComposerFile]>, disabled: Bool = false) {
    self._files = files
    self.disabled = disabled
  }

  private var room: Int { ComposerFile.limit - files.count }

  public var body: some View {
    Menu {
      Button("Photos", systemImage: "photo.on.rectangle") { picksPhotos = true }
      if UIImagePickerController.isSourceTypeAvailable(.camera) {
        Button("Camera", systemImage: "camera") { takesPhoto = true }
      }
      Button("Files", systemImage: "folder") { picksFiles = true }
    } label: {
      Icon("plus", size: 16)
        .foregroundStyle(Tokens.textMuted)
        .frame(width: 36, height: 36)
        .background(Tokens.surfacePanel, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Tokens.borderEmphasis))
        .hitArea()
    }
    .disabled(disabled || room <= 0)
    .accessibilityLabel("Attach")
    .photosPicker(
      isPresented: $picksPhotos, selection: $photos, maxSelectionCount: room, selectionBehavior: .ordered,
      matching: .images
    )
    .onChange(of: photos) { _, picked in
      guard !picked.isEmpty else { return }
      photos = []
      Task { await add(picked) }
    }
    .fullScreenCover(isPresented: $takesPhoto) {
      CameraPicker { image in files = ComposerFile.adding([image], to: files) }
        .ignoresSafeArea()
    }
    .fileImporter(isPresented: $picksFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
      do {
        let added = try result.get().prefix(room).map(ComposerFile.init(contentsOf:))
        files = ComposerFile.adding(added, to: files)
      } catch {
        self.error = error.localizedDescription
      }
    }
    .alert(
      "Couldn't attach", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } }),
      presenting: error
    ) { _ in
      Button("OK", role: .cancel) {}
    } message: { error in
      Text(error)
    }
  }

  /// Loads the picked photos in order, as JPEGs.
  private func add(_ picked: [PhotosPickerItem]) async {
    var images: [UIImage] = []
    for item in picked {
      do {
        guard let data = try await item.loadTransferable(type: Data.self), let image = UIImage(data: data) else {
          continue
        }
        images.append(image)
      } catch {
        self.error = error.localizedDescription
      }
    }
    files = ComposerFile.adding(images, to: files)
  }
}

/// The system camera. Calls `onPhoto` with the photo taken, then closes.
private struct CameraPicker: UIViewControllerRepresentable {
  let onPhoto: (UIImage) -> Void
  @Environment(\.dismiss) private var dismiss

  func makeUIViewController(context: Context) -> UIImagePickerController {
    let picker = UIImagePickerController()
    picker.sourceType = .camera
    picker.delegate = context.coordinator
    return picker
  }

  func updateUIViewController(_ picker: UIImagePickerController, context: Context) {
    context.coordinator.parent = self
  }

  func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

  @MainActor
  final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    var parent: CameraPicker

    init(parent: CameraPicker) { self.parent = parent }

    func imagePickerController(
      _ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
    ) {
      if let image = info[.originalImage] as? UIImage { parent.onPhoto(image) }
      parent.dismiss()
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { parent.dismiss() }
  }
}
