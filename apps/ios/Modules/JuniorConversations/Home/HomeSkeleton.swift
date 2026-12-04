import JuniorComponents
import SwiftUI

struct HomeSkeleton: View {
  var body: some View {
    VStack(alignment: .leading, spacing: 20) {
      group(3)
      group(2)
    }
    .accessibilityElement()
    .accessibilityLabel("Loading conversations")
  }

  private func group(_ count: Int) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Skeleton(width: 90, height: 12).padding(.vertical, 6).padding(.leading, 26)
      ForEach(0..<count, id: \.self) { _ in
        HStack(alignment: .top, spacing: 12) {
          Skeleton(width: 32, height: 32, radius: 6)
          VStack(alignment: .leading, spacing: 8) {
            Skeleton(width: 180, height: 14)
            Skeleton(height: 12)
          }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 12)
        .listCard()
      }
    }
  }
}
