import {
  isLegacyResultEventType,
  isAgentUpdateEventType,
  messageCardText,
} from "@sentry/junior/api/schema";
import type {
  ThreadTurnFailureCode,
  ThreadTurnFailureReason,
} from "@sentry/junior/api/schema";

import { withoutStandaloneUrl } from "../display-text/DisplayText";
import type {
  TranscriptViewAttachmentsDeliveredPart,
  TranscriptViewContextEventPart,
  TranscriptViewMessage,
  TranscriptViewStructuredEventPart,
  TranscriptViewReasoningPart,
  TranscriptViewSubagentPart,
  TranscriptViewTextPart,
  TranscriptViewToolCallPart,
} from "../types";
import { isThreadCard } from "./liveThreadCard";
import { memoryRecallContent } from "./turnContext";

export function isChildResultMessage(
  message: Pick<
    TranscriptViewMessage,
    "eventIdentifier" | "eventType" | "eventWatchId" | "role"
  >,
  cardChildIds: ReadonlySet<string>,
): boolean {
  return (
    message.role === "user" &&
    message.eventType !== undefined &&
    (isLegacyResultEventType(message.eventType) ||
      (isAgentUpdateEventType(message.eventType) &&
        message.eventWatchId === undefined)) &&
    (message.eventIdentifier === undefined ||
      cardChildIds.has(message.eventIdentifier))
  );
}

export function childCardIds(
  messages: readonly Pick<TranscriptViewMessage, "parts">[],
): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "subagent") ids.add(part.childThreadId);
    }
  }
  return ids;
}

function threadCardIds(
  messages: readonly Pick<TranscriptViewMessage, "cards">[],
): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const card of message.cards ?? []) {
      if (card.kind === "object" && isThreadCard(card)) ids.add(card.key);
    }
  }
  return ids;
}

function hasRecalledMemories(message: TranscriptViewMessage): boolean {
  return (
    message.contexts?.some((context) => memoryRecallContent(context)) === true
  );
}

export type RenderedFailureEntry = {
  key: string;
  kind: "failure";
  eventId?: string;
  failureCode: ThreadTurnFailureCode;
  failureReason?: ThreadTurnFailureReason;
  sentryEventUrl?: string;
  timestamp?: number | undefined;
};

export type RenderedAttachmentsDeliveredEntry = {
  key: string;
  kind: "attachments_delivered";
  part: TranscriptViewAttachmentsDeliveredPart;
  timestamp?: number | undefined;
};

export type RenderedContextEventEntry = {
  key: string;
  kind: "context";
  part: TranscriptViewContextEventPart;
  timestamp?: number | undefined;
};

export type RenderedSubagentEntry = {
  key: string;
  kind: "subagent";
  part: TranscriptViewSubagentPart;
  replyCard: boolean;
  timestamp?: number | undefined;
};

export type RenderedStructuredEventEntry = {
  key: string;
  kind: "structured_event";
  part: TranscriptViewStructuredEventPart;
  timestamp?: number | undefined;
};

export type RenderedToolEntry = {
  key: string;
  kind: "tool";
  part: TranscriptViewToolCallPart;
  timestamp?: number | undefined;
};

export type RenderedReasoningEntry = {
  key: string;
  kind: "reasoning";
  part: TranscriptViewReasoningPart;
  timestamp?: number | undefined;
};

export type RenderedMessageEntry = {
  key: string;
  kind: "message";
  message: Omit<TranscriptViewMessage, "parts"> & {
    parts: TranscriptViewTextPart[];
  };
};

export type RenderedTranscriptEntry = (
  | RenderedAttachmentsDeliveredEntry
  | RenderedContextEventEntry
  | RenderedFailureEntry
  | RenderedMessageEntry
  | RenderedStructuredEventEntry
  | RenderedReasoningEntry
  | RenderedSubagentEntry
  | RenderedToolEntry
) & {
  seq?: number;
};

export type TranscriptViewMode = "raw" | "rich";

export function groupTranscriptMessages(
  messages: TranscriptViewMessage[],
): RenderedTranscriptEntry[] {
  const entries: RenderedTranscriptEntry[] = [];
  const cardChildIds = childCardIds(messages);
  const replyCardIds = threadCardIds(messages);

  for (const message of messages) {
    if (
      isChildResultMessage(message, cardChildIds) &&
      !hasRecalledMemories(message)
    ) {
      continue;
    }
    const seq = message.pending ? undefined : message.sourceSeq;
    const source = seq === undefined ? {} : { seq };
    let textParts: TranscriptViewTextPart[] = [];
    let textGroup = 0;
    const flushMessage = () => {
      if (textParts.length === 0) return;
      const nextMessage =
        textGroup === 0 && textParts.length === message.parts.length
          ? message
          : { ...message, parts: textParts };
      entries.push({
        key: `${message.sourceSeq}:message:${textGroup}`,
        kind: "message",
        message: nextMessage as RenderedMessageEntry["message"],
        ...source,
      });
      textParts = [];
      textGroup += 1;
    };

    for (const [partIndex, part] of message.parts.entries()) {
      if (part.type === "text") {
        textParts.push(part);
        continue;
      }

      flushMessage();
      if (part.type === "tool_call") {
        entries.push({
          key: `tool:${part.id}`,
          kind: "tool",
          ...source,
          part,
          timestamp: part.startedTimestamp ?? message.timestamp,
        });
      } else if (part.type === "reasoning") {
        entries.push({
          key: `${message.sourceSeq}:reasoning:${partIndex}`,
          kind: "reasoning",
          ...source,
          part,
          timestamp: message.timestamp,
        });
      } else if (part.type === "subagent") {
        entries.push({
          key: `subagent:${part.id}`,
          kind: "subagent",
          ...source,
          part,
          replyCard: replyCardIds.has(part.childThreadId),
          timestamp: message.timestamp,
        });
      } else if (part.type === "structured_event") {
        entries.push({
          key: `${message.sourceSeq}:structured-event:${part.namespace}:${part.name}`,
          kind: "structured_event",
          ...source,
          part,
          timestamp: message.timestamp,
        });
      } else if (part.type === "attachments_delivered") {
        entries.push({
          key: `${message.sourceSeq}:attachments-delivered`,
          kind: "attachments_delivered",
          ...source,
          part,
          timestamp: message.timestamp,
        });
      } else {
        entries.push({
          key: `${message.sourceSeq}:context:${partIndex}`,
          kind: "context",
          ...source,
          part,
          timestamp: message.timestamp,
        });
      }
    }

    flushMessage();
    if (message.failureCode) {
      entries.push({
        key: `${message.sourceSeq}:failure`,
        kind: "failure",
        ...source,
        failureCode: message.failureCode,
        ...(message.failureReason
          ? { failureReason: message.failureReason }
          : undefined),
        ...(message.eventId ? { eventId: message.eventId } : undefined),
        ...(message.sentryEventUrl
          ? { sentryEventUrl: message.sentryEventUrl }
          : undefined),
        timestamp: message.timestamp,
      });
    }
  }

  return entries;
}

export function textWithoutCardUrls(
  message: TranscriptViewMessage,
  text: string,
): string {
  return (message.cards ?? []).reduce(
    (rest, card) =>
      card.kind === "object" && card.url
        ? withoutStandaloneUrl(rest, card.url)
        : rest,
    text,
  );
}

export function messageRawText(message: TranscriptViewMessage): string {
  const body = message.parts
    .map((part) => {
      if (part.type === "text") return part.text ?? "";
      if (part.type === "reasoning") return part.text ?? "reasoning redacted";
      if (part.type === "tool_call") return `tool_call ${part.name}`;
      if (part.type === "subagent") {
        return [
          `subagent ${part.agentName ?? part.subagentKind}`,
          ...(part.title ? [`title ${part.title}`] : []),
          ...(part.task ? [`task ${part.task}`] : []),
          `status ${part.status}`,
        ].join("\n");
      }
      if (part.type === "structured_event") {
        return [
          part.presentation.title,
          part.presentation.preview,
          ...(part.presentation.details ?? []).flatMap((detail) => [
            detail.title,
            detail.description,
            detail.content,
            ...(detail.metadata ?? []),
          ]),
        ]
          .filter((line): line is string => line !== undefined)
          .join("\n");
      }
      if (part.type === "attachments_delivered") {
        return part.attachments
          .map((attachment) => attachment.filename)
          .join("\n");
      }
      return ["context compacted", part.event.summary]
        .filter((line): line is string => line !== undefined)
        .join("\n");
    })
    .filter((part) => part.trim().length > 0)
    .join("\n\n");
  return [
    body,
    ...(message.attachments ?? []).map(
      (attachment) =>
        `[attachment] ${attachment.filename} (${attachment.contentType}, ${attachment.bytes} bytes)`,
    ),
    ...(message.cards ?? []).map(messageCardText),
  ]
    .filter(Boolean)
    .join("\n\n");
}
