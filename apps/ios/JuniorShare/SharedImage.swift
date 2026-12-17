import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

/// One shared image: the JPEG that uploads, and its preview.
struct SharedImage: Identifiable {
  let id = UUID()
  let jpeg: Data
  let preview: UIImage

  /// The longest side of an upload, in pixels. An extension gets far less
  /// memory than the app, so a photo never decodes at full size here.
  private static let uploadPixels = 3072
  private static let previewPixels = 240

  /// The image that `provider` holds, or nil when it does not load.
  @MainActor static func load(_ provider: NSItemProvider) async -> SharedImage? {
    guard let data = try? await imageData(provider), let encoded = await encode(data),
      let preview = UIImage(data: encoded.preview)
    else { return nil }
    return SharedImage(jpeg: encoded.jpeg, preview: preview)
  }

  @MainActor private static func imageData(_ provider: NSItemProvider) async throws -> Data {
    try await withCheckedThrowingContinuation { continuation in
      _ = provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, error in
        if let data {
          continuation.resume(returning: data)
        } else {
          continuation.resume(throwing: error ?? CocoaError(.fileReadUnknown))
        }
      }
    }
  }

  /// The upload and preview JPEGs of `data`, made off the main actor.
  private static func encode(_ data: Data) async -> (jpeg: Data, preview: Data)? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      let jpeg = encodeJPEG(source, maxPixels: uploadPixels, quality: 0.85),
      let preview = encodeJPEG(source, maxPixels: previewPixels, quality: 0.8)
    else { return nil }
    return (jpeg, preview)
  }

  /// `source` as a JPEG at most `maxPixels` on its longest side, turned
  /// upright. ImageIO decodes it at that size, not at full size.
  private static func encodeJPEG(_ source: CGImageSource, maxPixels: Int, quality: Double) -> Data? {
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPixels,
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
    let output = NSMutableData()
    guard
      let destination = CGImageDestinationCreateWithData(
        output as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil)
    else { return nil }
    CGImageDestinationAddImage(
      destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { return nil }
    return output as Data
  }
}
