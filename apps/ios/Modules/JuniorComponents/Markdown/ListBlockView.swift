import JuniorKit
import SwiftUI

struct ListBlockView: View {
  let ordered: Bool
  let start: Int
  let items: [MarkdownListItem]
  let step: TextStep
  let color: Color

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      ForEach(Array(items.enumerated()), id: \.offset) { index, item in
        HStack(alignment: .firstTextBaseline, spacing: 0) {
          marker(index, item)
            .frame(width: 24, alignment: ordered ? .trailing : .center)
            .padding(.trailing, ordered ? 6 : 2)
          MarkdownView(blocks: item.blocks, step: step, color: color, spacing: 6)
        }
      }
    }
  }

  @ViewBuilder private func marker(_ index: Int, _ item: MarkdownListItem) -> some View {
    if let checked = item.checked {
      Icon(checked ? "checkmark.square.fill" : "square", size: 14)
        .foregroundStyle(checked ? Tokens.accent : Tokens.textMuted)
    } else if ordered {
      Text("\(start + index).")
        .type(step)
        .monospacedDigit()
        .foregroundStyle(Tokens.textMuted)
    } else {
      Text("•")
        .type(step)
        .foregroundStyle(Tokens.textMuted)
    }
  }
}
