import JuniorComponents
import SwiftUI

struct TranscriptSkeleton: View {
  var body: some View {
    VStack(alignment: .leading, spacing: 24) {
      ForEach(0..<3, id: \.self) { index in
        HStack(alignment: .top, spacing: 8) {
          Skeleton(width: 24, height: 24, radius: 12)
          VStack(alignment: .leading, spacing: 8) {
            Skeleton(width: 120, height: 14)
            Skeleton(height: 14)
            Skeleton(width: index == 1 ? 160 : 240, height: 14)
          }
        }
      }
    }
    .padding(16)
    .accessibilityElement()
    .accessibilityLabel("Loading conversation")
  }
}
