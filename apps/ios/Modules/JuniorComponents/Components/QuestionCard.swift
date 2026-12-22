import JuniorKit
import JuniorState
import SwiftUI

/// A question that the agent asked, as the dashboard's question card. An open
/// question takes the answer here: pick choices or type, then Answer sends it.
/// A closed one shows its answer and who gave it.
public struct QuestionCard: View {
  @Environment(WindowModel.self) private var window
  private let question: MessageQuestion
  private let showsTitle: Bool
  private let send: @MainActor (QuestionAnswer) async -> Bool
  @State private var answer = QuestionAnswer()
  @State private var sending = false
  @State private var failed = false

  /// `send` sends the answer, and returns false when it failed. Hide the
  /// title on a screen that already shows it.
  public init(
    question: MessageQuestion, showsTitle: Bool = true, send: @escaping @MainActor (QuestionAnswer) async -> Bool
  ) {
    self.question = question
    self.showsTitle = showsTitle
    self.send = send
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if showsTitle {
        Text(question.title).type(.sm, .semibold).foregroundStyle(Tokens.text)
          .fixedSize(horizontal: false, vertical: true)
      }
      if let text = question.text {
        MarkdownView(blocks: parseMarkdown(text), step: .sm, color: Tokens.textSubtle)
      }
      if question.status == .open { form } else { result }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(14)
    .panelCard(radius: 10)
    .accessibilityElement(children: .contain)
  }

  private var showsLabels: Bool { question.fields.count > 1 }

  @ViewBuilder private var form: some View {
    VStack(alignment: .leading, spacing: 16) {
      ForEach(question.fields, id: \.id) { field in
        FieldForm(field: field, showsLabel: showsLabels || field.question == nil, answer: $answer)
      }
      if !question.fields.isEmpty { AnswerInput(label: "Additional notes", text: $answer.note) }
    }
    .disabled(sending)
    if failed { InlineError(text: "Could not send your answer. Try again.") }
    HStack(spacing: 8) {
      HStack(spacing: 6) {
        Dot(color: Tokens.accent)
        Text(progress).type(.xs, .medium)
      }
      .foregroundStyle(Tokens.accent)
      Spacer(minLength: 0)
      if question.fields.isEmpty {
        // The server takes no answer to a question without fields.
        Button("Open") { window.path.append(.inboxItem(question.itemId)) }
          .buttonStyle(.dashboard(.outline))
      } else {
        Button("Answer", action: submit)
          .buttonStyle(.dashboard(.primary))
          .disabled(sending || answer.isEmpty)
          .accessibilityIdentifier("question-answer")
      }
    }
  }

  /// With more than one field, how many the answer covers so far.
  private var progress: String {
    showsLabels && !answer.isEmpty ? "\(answer.count) of \(question.fields.count) answered" : "Needs an answer"
  }

  private func submit() {
    guard !sending else { return }
    sending = true
    failed = false
    Task {
      failed = await !send(answer)
      sending = false
    }
  }

  @ViewBuilder private var result: some View {
    ForEach(question.fields, id: \.id) { field in
      FieldResult(field: field, showsLabel: showsLabels || field.question == nil)
    }
    if let note = question.note {
      AnswerLine(label: "Additional notes", value: note)
    }
    switch question.status {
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

/// A field's label and question.
private struct FieldHeader: View {
  let field: MessageQuestion.Field
  let showsLabel: Bool
  var hint: String? = nil

  var body: some View {
    if showsLabel || hint != nil {
      HStack(spacing: 8) {
        if showsLabel { Text(field.label) }
        if let hint { Text(hint) }
      }
      .type(.xs, .medium)
      .foregroundStyle(Tokens.textMuted)
    }
    if let text = field.question {
      Text(text).type(.base).foregroundStyle(Tokens.text).fixedSize(horizontal: false, vertical: true)
    }
  }
}

/// One field of an open question: its choices as buttons, or a text input.
private struct FieldForm: View {
  let field: MessageQuestion.Field
  let showsLabel: Bool
  @Binding var answer: QuestionAnswer

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      FieldHeader(field: field, showsLabel: showsLabel, hint: field.multiple == true ? "Pick any" : nil)
      if let options = field.options {
        ForEach(options, id: \.label) { option in
          OptionButton(option: option, picked: answer[field.id].contains(option.label)) {
            answer.toggle(option.label, in: field)
          }
        }
      } else {
        AnswerInput(label: "Your answer", text: text)
      }
    }
  }

  private var text: Binding<String> {
    Binding(get: { answer[field.id].first ?? "" }, set: { answer[field.id] = [$0] })
  }
}

/// A choice to pick. A tap on a picked choice clears it.
private struct OptionButton: View {
  let option: MessageQuestion.Option
  let picked: Bool
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: 10) {
        VStack(alignment: .leading, spacing: 2) {
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(option.label).type(.sm, .medium).foregroundStyle(Tokens.text)
            if option.recommended == true {
              Text("Suggested").type(.xs).foregroundStyle(Tokens.accentText)
            }
          }
          if let description = option.description {
            Text(description).type(.xs).foregroundStyle(Tokens.textMuted)
          }
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        Icon("check", size: 16).foregroundStyle(Tokens.accentText).opacity(picked ? 1 : 0)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .frame(minHeight: 44)
      .background(picked ? Tokens.accent.opacity(0.1) : .clear, in: RoundedRectangle(cornerRadius: 6))
      .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(picked ? Tokens.accent : Tokens.border))
      .contentShape(RoundedRectangle(cornerRadius: 6))
    }
    .buttonStyle(PressableStyle(radius: 6))
    .accessibilityAddTraits(picked ? .isSelected : [])
  }
}

private struct AnswerInput: View {
  let label: String
  @Binding var text: String

  var body: some View {
    TextField(label, text: $text, axis: .vertical)
      .type(.sm)
      .foregroundStyle(Tokens.text)
      .lineLimit(1...6)
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .background(Tokens.ink, in: RoundedRectangle(cornerRadius: 6))
      .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Tokens.borderEmphasis))
  }
}

/// One field of a closed question: its choices with the picked ones checked,
/// or the typed answer.
private struct FieldResult: View {
  let field: MessageQuestion.Field
  let showsLabel: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      FieldHeader(field: field, showsLabel: showsLabel)
      if let options = field.options {
        FlowRow(items: options.map(\.label)) { option in
          OptionChip(label: option, picked: field.answers?.contains(option) == true)
        }
      } else if let answers = field.answers {
        AnswerLine(label: nil, value: answers.joined(separator: "\n"))
      }
    }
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
