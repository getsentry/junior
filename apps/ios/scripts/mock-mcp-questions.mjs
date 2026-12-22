import {
  ASK_TOOL_NAMES,
  inboxItemQuestion,
  isAgentMessageEventType,
  normalizeUserInputAnswer,
} from "../../../packages/junior-dashboard/node_modules/@sentry/junior/dist/api/schema.js";

const ANSWERED_REGION_ID = "qa-canary-region";

export function askItemIds(data) {
  if (data.type !== "tool_calls") return [];
  return data.calls.flatMap((call) =>
    call.status === "completed" && ASK_TOOL_NAMES.has(call.name)
      ? [JSON.parse(call.output).item.id]
      : [],
  );
}

export function mcpQuestion(question) {
  const request = inboxItemQuestion(question.request);
  const answer =
    request && question.answer
      ? normalizeUserInputAnswer(request, question.answer)
      : undefined;
  return {
    itemId: question.id,
    title: question.title,
    text: request ? request.question : question.body,
    fields: (request?.fields ?? []).map((field) => ({
      id: field.id,
      label: field.label,
      question: field.description,
      options: field.options,
      multiple: field.kind === "multi_choice" || undefined,
      answers: answer?.values[field.id],
    })),
    note: answer?.other,
    status: question.answer
      ? "answered"
      : question.closedAt
        ? "dismissed"
        : "open",
    answeredBy: question.answeredBy?.displayName ?? question.answeredBy?.email,
  };
}

export function questionMessage(event, questions) {
  const asked = askItemIds(event.data).flatMap((id) => questions.get(id) ?? []);
  return asked.length
    ? [
        {
          seq: event.seq,
          messageId: `questions:${event.seq}`,
          createdAt: event.createdAt,
          role: "assistant",
          text: asked.map(({ title }) => title).join("\n\n"),
          questions: asked,
        },
      ]
    : [];
}

export function questionChange(data, questions) {
  const region = questions.get(ANSWERED_REGION_ID);
  return data.role === "user" && region && data.text === region.note
    ? { kind: "answered", question: region }
    : undefined;
}

export function agentMessageFrom(event) {
  const { data } = event;
  if (!data.eventType || !isAgentMessageEventType(data.eventType)) {
    return undefined;
  }
  const body =
    /<agent-message[^>]*>\n[^\n]*\n([\s\S]*?)\n<\/agent-message>/.exec(
      data.text ?? "",
    )?.[1];
  if (!body) return undefined;
  const peer = event.agentMessagePeers?.find(
    ({ threadId }) => threadId === data.eventIdentifier,
  );
  return {
    text: body,
    author: peer?.actor?.fullName ?? peer?.actor?.email,
    thread: peer && { threadId: peer.threadId, title: peer.title },
  };
}
