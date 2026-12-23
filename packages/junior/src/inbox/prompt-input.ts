import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { RuntimeInstructionInput } from "@/chat/agent/instruction-input";
import { escapeTagText, renderTag } from "@sentry/junior-plugin-api";
import {
  formatUserInputAnswer,
  normalizeUserInputAnswer,
  type UserInputAnswer,
  type UserInputRequest,
} from "@/questions/user-input-request";
import type { InboxItemChangeRecord } from "@/threads/inbox-item-change";
import { personName } from "./messages";
import { getInboxItem, type InboxItem } from "./store";
import { askToolCallId, inboxItemQuestion } from "@/questions/request";

const QUESTION_MAX_LENGTH = 512;

function typedAnswerText(
  request: UserInputRequest,
  answer: UserInputAnswer,
): string {
  const normalized = normalizeUserInputAnswer(request, answer);
  return [
    ...request.fields.flatMap((field) =>
      field.kind === "text" ? (normalized.values[field.id] ?? []) : [],
    ),
    ...(normalized.other ? [normalized.other] : []),
  ].join("\n\n");
}

function shortQuestion(text: string): string {
  const question = text.trim();
  return question.length > QUESTION_MAX_LENGTH
    ? `${question.slice(0, QUESTION_MAX_LENGTH - 1)}…`
    : question;
}

function questionAnswerLines(
  request: UserInputRequest,
  answer: UserInputAnswer,
): string[] {
  const normalized = normalizeUserInputAnswer(request, answer);
  const { other } = normalized;
  const pairs = request.fields.map(
    (field) =>
      `"${shortQuestion(field.description ?? field.label)}"="${normalized.values[field.id]?.join(", ") || "(no answer)"}"`,
  );
  return [
    `The person has answered your questions: ${pairs.join(", ")}`,
    ...(other ? [`They also wrote: ${other}`] : []),
    "You can now continue with their answers in mind.",
  ];
}

function askToolUseId(item: InboxItem): string | undefined {
  return item.owner.kind === "conversation"
    ? askToolCallId(item.subject.id, item.owner.id)
    : undefined;
}

function renderInboxItemAnswer(
  item: InboxItem,
): RuntimeInstructionInput | undefined {
  const request = inboxItemQuestion(item.request);
  if (!request || !item.answer) return undefined;
  const requestText = typedAnswerText(request, item.answer);
  const by = item.closedBy;
  const text = renderTag(
    "question-answer",
    { tool_use_id: askToolUseId(item) },
    [
      ...(by ? [`Answered by: ${personName(by)}`] : []),
      ...(request.question
        ? [
            `Question: ${shortQuestion(request.question)}`,
            formatUserInputAnswer(request, item.answer),
          ]
        : questionAnswerLines(request, item.answer)),
    ].map(escapeTagText),
  );
  return {
    kind: "runtime",
    text,
    ...(requestText ? { requestText } : undefined),
  };
}

export async function loadInboxItemInput(
  app: Pick<BaseContext, "sql"> & Pick<PluginsContext, "plugins">,
  record: InboxItemChangeRecord | undefined,
): Promise<RuntimeInstructionInput | undefined> {
  if (record?.kind !== "submitted") return undefined;
  const item = await getInboxItem(app.sql.db(), record.reviewItemId);
  return item ? renderInboxItemAnswer(item) : undefined;
}
