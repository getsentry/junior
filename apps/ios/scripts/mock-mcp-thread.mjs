import { isEventMessage } from "../../../packages/junior-dashboard/node_modules/@sentry/junior/dist/api/schema.js";
import {
  agentMessageFrom,
  questionChange,
  questionMessage,
} from "./mock-mcp-questions.mjs";

export function mcpLinkedWork(detail) {
  return (detail.annotations ?? []).flatMap((annotation) => {
    if (!annotation.url) return [];
    const objectType =
      annotation.objectType ??
      detail.sidebarAnnotations?.find(
        (candidate) => candidate.key === annotation.key,
      )?.objectType ??
      "item";
    const title =
      annotation.kind === "object" && annotation.title !== annotation.label
        ? annotation.title
        : undefined;
    const status = annotation.kind === "object" ? annotation.status : undefined;
    return [
      {
        plugin: annotation.plugin,
        key: annotation.key,
        objectType,
        label: annotation.label,
        ...(title ? { title } : undefined),
        ...(status ? { status } : undefined),
        url: annotation.url,
      },
    ];
  });
}

export function mcpAttachments(attachments) {
  return attachments?.length
    ? attachments.map(({ bytes, contentType, filename }) => ({
        bytes,
        contentType,
        filename,
      }))
    : undefined;
}

export const AVATAR_PREFIX = "/api/people/avatars/";

export function mcpAuthor(message, authors) {
  const identity =
    (message.actorIdentityId && authors?.[message.actorIdentityId]) ||
    message.actorIdentity;
  const photo = identity?.avatarUrl;
  return {
    author: identity?.fullName ?? identity?.slackUserName ?? identity?.email,
    authorAvatarUrl: photo?.startsWith(AVATAR_PREFIX) ? photo : undefined,
  };
}

export function mcpMessages(events, authors, questions = new Map()) {
  return events.flatMap((event) => {
    const data = event.data;
    if (data.type === "tool_calls") return questionMessage(event, questions);
    if (data.type === "attachments_delivered") {
      return [
        {
          seq: event.seq,
          messageId: `files:${event.seq}`,
          createdAt: event.createdAt,
          role: "assistant",
          text: "",
          attachments: mcpAttachments(data.attachments),
        },
      ];
    }
    if (data.type !== "message" || data.role === "system") return [];
    const text = data.text ?? "";
    const attachments = mcpAttachments(data.attachments);
    if (!text && !attachments && !data.cards?.length) return [];
    return [
      {
        seq: event.seq,
        messageId: data.messageId,
        createdAt: event.createdAt,
        role: data.role,
        ...mcpAuthor(data, authors),
        text,
        attachments,
        cards: data.cards?.length
          ? data.cards.map(({ key, plugin }) => ({ key, plugin }))
          : undefined,
        events: isEventMessage(data) ? data.events?.length || 1 : undefined,
        from: agentMessageFrom(event),
        questionChange: questionChange(data, questions),
      },
    ];
  });
}

export function latestTurnReasoning(events) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const data = events[index].data;
    if (data.type === "message") return undefined;
    if (data.type === "turn_lifecycle" && data.state === "started") {
      return undefined;
    }
    const parts =
      data.type === "assistant_message"
        ? data.parts
        : data.type === "tool_calls"
          ? (data.assistant?.parts ?? [])
          : [];
    for (let part = parts.length - 1; part >= 0; part -= 1) {
      const text =
        parts[part].type === "reasoning" ? parts[part].text?.trim() : "";
      if (text) return text;
    }
  }
  return undefined;
}
