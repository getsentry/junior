import JuniorKit
import SwiftUI

/// GFM table: bordered, horizontally scrolling, cells sized to content.
struct TableBlockView: View {
  let table: MarkdownTable

  var body: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
        GridRow {
          ForEach(Array(table.header.enumerated()), id: \.offset) { column, cell in
            Text(styledInline(cell, step: .xs, color: Tokens.textMuted))
              .type(.xs, .medium)
              .lineLimit(1)
              .fixedSize()
              .padding(.horizontal, 10)
              .padding(.vertical, 6)
              .frame(maxWidth: .infinity, alignment: alignment(column))
              .background(Tokens.overlaySoft)
          }
        }
        Rectangle().fill(Tokens.border).frame(height: 1).gridCellUnsizedAxes(.horizontal)
        ForEach(Array(table.rows.enumerated()), id: \.offset) { index, row in
          if index > 0 {
            Rectangle().fill(Tokens.borderSubtle).frame(height: 1).gridCellUnsizedAxes(.horizontal)
          }
          GridRow {
            ForEach(Array(row.enumerated()), id: \.offset) { column, cell in
              Text(styledInline(cell, step: .sm, color: Tokens.text))
                .lineLimit(1)
                .fixedSize()
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, alignment: alignment(column))
            }
          }
        }
      }
    }
    .background(Tokens.fillFaint)
    .clipShape(RoundedRectangle(cornerRadius: 6))
    .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Tokens.border))
  }

  private func alignment(_ column: Int) -> Alignment {
    switch table.alignments.indices.contains(column) ? table.alignments[column] : .leading {
    case .leading: .leading
    case .center: .center
    case .trailing: .trailing
    }
  }
}
