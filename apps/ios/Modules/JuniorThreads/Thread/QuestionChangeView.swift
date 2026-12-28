import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// A message in which its author answered, dismissed, or took a question, as
/// the dashboard's `InboxItemChangeRow`: the verb and the question's title,
/// then the answers.
struct QuestionChangeView: View {
  @Environment(WindowModel.self) private var window
  let change: QuestionChange

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Button {
        window.path.append(.inboxItem(change.question.itemId))
      } label: {
        (Text(verb + " ").foregroundStyle(Tokens.textMuted)
          + Text(change.question.title).foregroundStyle(Tokens.text).underline(color: Tokens.borderEmphasis))
          .type(.sm)
          .multilineTextAlignment(.leading)
          .padding(.leading, 8)
          .overlay(alignment: .leading) { Rectangle().fill(Tokens.borderEmphasis).frame(width: 2) }
      }
      .buttonStyle(.plain)
      if change.kind == .answered, !rows.isEmpty {
        VStack(alignment: .leading, spacing: 6) {
          ForEach(rows, id: \.self) { row in
            VStack(alignment: .leading, spacing: 2) {
              if rows.count > 1 {
                Text(row.label).type(.xs, .medium).foregroundStyle(Tokens.textMuted)
              }
              Text(row.value).type(.base).foregroundStyle(Tokens.text).fixedSize(horizontal: false, vertical: true)
            }
          }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .panelCard(radius: 10)
      }
    }
  }

  private var verb: String {
    switch change.kind {
    case .answered: "Answered"
    case .dismissed: "Dismissed"
    case .taken: "Took"
    default: change.kind.rawValue.capitalized
    }
  }

  private var rows: [AnswerRow] {
    let fields = change.question.fields.compactMap { field in
      field.answers.map { AnswerRow(label: field.label, value: $0.joined(separator: ", ")) }
    }
    return fields + (change.question.note.map { [AnswerRow(label: "Additional notes", value: $0)] } ?? [])
  }
}

private struct AnswerRow: Hashable {
  let label: String
  let value: String
}
