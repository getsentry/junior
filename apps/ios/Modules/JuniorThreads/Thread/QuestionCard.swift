import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// A question that the agent asked, as the dashboard's question card: each
/// field with its choices and its answer, and the state of the question.
/// The app cannot answer yet, so an open question opens its Inbox item.
struct QuestionCard: View {
  @Environment(WindowModel.self) private var window
  let question: MessageQuestion

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text(question.title).type(.sm, .semibold).foregroundStyle(Tokens.text)
        .fixedSize(horizontal: false, vertical: true)
      if let text = question.text {
        MarkdownView(blocks: parseMarkdown(text), step: .sm, color: Tokens.textSubtle)
      }
      ForEach(Array(question.fields.enumerated()), id: \.offset) { _, field in
        FieldView(field: field, showsLabel: question.fields.count > 1 || field.question == nil)
      }
      if let note = question.note {
        AnswerLine(label: "Additional notes", value: note)
      }
      footer
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(14)
    .panelCard(radius: 10)
    .accessibilityElement(children: .contain)
  }

  @ViewBuilder private var footer: some View {
    switch question.status {
    case .open:
      HStack(spacing: 8) {
        HStack(spacing: 6) {
          Dot(color: Tokens.accent)
          Text("Needs an answer").type(.xs, .medium)
        }
        .foregroundStyle(Tokens.accent)
        Spacer(minLength: 0)
        Button("Answer") { window.path.append(.inboxItem(question.itemId)) }
          .buttonStyle(.dashboard(.primary))
          .accessibilityIdentifier("question-answer")
      }
    case .answered:
      status(icon: "circle-check", text: question.answeredBy.map { "Answered by \($0)" } ?? "Answered")
    case .dismissed:
      status(icon: "circle-x", text: "Dismissed")
    default:
      EmptyView()
    }
  }

  private func status(icon: String, text: String) -> some View {
    HStack(spacing: 6) {
      Icon(icon, size: 12)
      Text(text).type(.xs, .medium)
    }
    .foregroundStyle(Tokens.textMuted)
  }
}

/// One field: its label, its question, and its choices with the picked ones
/// checked, or the typed answer.
private struct FieldView: View {
  let field: MessageQuestion.Field
  let showsLabel: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if showsLabel {
        Text(field.label).type(.xs, .medium).foregroundStyle(Tokens.textMuted)
      }
      if let text = field.question {
        Text(text).type(.base).foregroundStyle(Tokens.text).fixedSize(horizontal: false, vertical: true)
      }
      if let options = field.options {
        FlowRow(items: options) { option in
          OptionChip(label: option, picked: picked.contains(option))
        }
      } else if let answer = field.answer {
        AnswerLine(label: nil, value: answer)
      }
    }
  }

  /// The server joins the picked choices with ", ".
  private var picked: Set<String> {
    guard let answer = field.answer, let options = field.options else { return [] }
    if options.contains(answer) { return [answer] }
    return Set(answer.components(separatedBy: ", ")).intersection(options)
  }
}

private struct OptionChip: View {
  let label: String
  let picked: Bool

  var body: some View {
    HStack(spacing: 4) {
      if picked { Icon("check", size: 12) }
      Text(label).type(.xs, .medium).lineLimit(2)
    }
    .foregroundStyle(picked ? Tokens.accentText : Tokens.textSubtle)
    .padding(.horizontal, 8)
    .frame(minHeight: 26)
    .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(picked ? Tokens.accent : Tokens.border))
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(picked ? .isSelected : [])
  }
}

/// A typed answer or a note, set off by a bar on its leading edge.
private struct AnswerLine: View {
  let label: String?
  let value: String

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      if let label { Text(label).type(.xs, .medium).foregroundStyle(Tokens.textMuted) }
      Text(value).type(.sm).foregroundStyle(Tokens.text).fixedSize(horizontal: false, vertical: true)
    }
    .padding(.leading, 8)
    .overlay(alignment: .leading) { Rectangle().fill(Tokens.borderEmphasis).frame(width: 2) }
  }
}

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
      field.answer.map { AnswerRow(label: field.label, value: $0) }
    }
    return fields + (change.question.note.map { [AnswerRow(label: "Additional notes", value: $0)] } ?? [])
  }
}

private struct AnswerRow: Hashable {
  let label: String
  let value: String
}
