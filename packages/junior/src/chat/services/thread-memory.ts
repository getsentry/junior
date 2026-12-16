import { messageCardRef, type MessageCard } from "@/threads/cards";
import type { BotConfig } from "@/chat/config";
import type { ThreadMessage, ThreadState } from "@/chat/state/thread";
import { setSpanAttributes } from "@/chat/logging";
import {
  calculateContextCompactionTargetTokens,
  getThreadContextCompactionTriggerTokens,
} from "@/chat/services/context-budget";
import { estimateTextTokens } from "@/chat/services/token-estimate";

import {
  parseSlackMessageTs,
  type SlackMessageTs,
} from "@/chat/slack/timestamp";
import { escapeTagTextAndQuotes } from "@sentry/junior-plugin-api";

const CONTEXT_MIN_LIVE_MESSAGES = 12;
const SLACK_USER_ID_DISPLAY_PATTERN = /^[UW][A-Z0-9]{5,}$/;

export function normalizeThreadText(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim();
}

function buildImageContextSuffix(
  message: ThreadMessage,
  thread: ThreadState | undefined,
): string {
  const byFileId = thread?.vision.byFileId;
  const imageFileIds = message.meta?.imageFileIds ?? [];
  if (!byFileId || imageFileIds.length === 0) {
    return "";
  }

  const summaries = imageFileIds
    .map((fileId) => byFileId[fileId]?.summary?.trim())
    .filter((summary): summary is string => Boolean(summary));
  if (summaries.length === 0) {
    return "";
  }

  return ` [image context: ${escapeTagTextAndQuotes(summaries.join(" | "))}]`;
}

export const SKIPPED_MARKER_PREFIX = "assistant skipped: ";

export function renderThreadMessageLine(
  message: ThreadMessage,
  assistantName: string,
  thread?: ThreadState,
  text: string = message.text,
): string {
  const displayName = escapeTagTextAndQuotes(
    threadAuthorDisplayName(message, assistantName),
  );
  const lineText = escapeTagTextAndQuotes(text.replace(/\s+/g, " "));

  const markers: string[] = [];
  if (message.meta?.replied === false) {
    markers.push(
      escapeTagTextAndQuotes(
        `${SKIPPED_MARKER_PREFIX}${message.meta?.skippedReason ?? "no-reply route"}`,
      ),
    );
  }
  if (message.meta?.explicitMention) {
    markers.push("explicit mention");
  }

  const markerSuffix = markers.length > 0 ? ` (${markers.join("; ")})` : "";
  const imageContext = buildImageContextSuffix(message, thread);
  return `[${message.role}] ${displayName}: ${lineText}${imageContext}${markerSuffix}`;
}

export function threadAuthorDisplayName(
  message: ThreadMessage,
  assistantName: string,
): string {
  const author = message.author;
  const fullName = authorDisplayField(author?.fullName, author?.userId);
  const userName = authorDisplayField(author?.userName, author?.userId);
  return (
    fullName ??
    userName ??
    (message.role === "assistant" ? assistantName : message.role)
  );
}

function authorDisplayField(
  value: string | undefined,
  userId: string | undefined,
): string | undefined {
  if (!value || value === userId || SLACK_USER_ID_DISPLAY_PATTERN.test(value)) {
    return undefined;
  }
  return value;
}

export function estimateThreadMessagesTokens(
  thread: ThreadState,
  assistantName: string,
): number {
  return estimateTextTokens(
    thread.messages
      .map((message) => renderThreadMessageLine(message, assistantName, thread))
      .join("\n"),
  );
}

export function upsertThreadMessage(
  thread: ThreadState,
  message: ThreadMessage,
): string {
  const existingIndex = thread.messages.findIndex(
    (entry) => entry.id === message.id,
  );
  if (existingIndex >= 0) {
    thread.messages[existingIndex] = {
      ...thread.messages[existingIndex],
      ...message,
      meta: {
        ...thread.messages[existingIndex]?.meta,
        ...message.meta,
      },
    };
    return message.id;
  }

  thread.messages.push(message);
  return message.id;
}

export function recordDeliveredAssistantMessage(args: {
  assistantName: string;
  cards?: MessageCard[] | undefined;
  conversation: ThreadState;
  sessionId: string;
  source?: "slack" | "web" | undefined;
  text: string;
  userMessageId?: string | undefined;
}): string {
  const prefix = `${args.sessionId}:assistant:`;
  const ordinal =
    args.conversation.messages.filter((message) =>
      message.id.startsWith(prefix),
    ).length + 1;
  const messageId = `${prefix}${ordinal}`;
  markThreadMessage(args.conversation, args.userMessageId, {
    replied: true,
    skippedReason: undefined,
  });
  const objectCards = args.cards?.map(messageCardRef);
  upsertThreadMessage(args.conversation, {
    id: messageId,
    role: "assistant",
    text: normalizeThreadText(args.text),
    createdAtMs: Date.now(),
    author: {
      userName: args.assistantName,
      isBot: true,
    },
    meta: {
      ...(objectCards?.length ? { objectCards } : undefined),
      replied: true,
      ...(args.source ? { source: args.source } : undefined),
    },
  });
  return messageId;
}

export function turnHasReply(thread: ThreadState, turnId: string): boolean {
  const assistantPrefix = `${turnId}:assistant:`;
  return thread.messages.some(
    (message) =>
      message.role === "assistant" && message.id.startsWith(assistantPrefix),
  );
}

export function markThreadMessage(
  thread: ThreadState,
  messageId: string | undefined,
  patch: Partial<NonNullable<ThreadMessage["meta"]>>,
): void {
  if (!messageId) return;

  const messageIndex = thread.messages.findIndex(
    (entry) => entry.id === messageId,
  );
  if (messageIndex < 0) return;

  const current = thread.messages[messageIndex];
  if (!current) return;
  thread.messages[messageIndex] = {
    ...current,
    meta: {
      ...(current.meta ?? {}),
      ...patch,
    },
  };
}

export function latestThreadMessageSeq(
  thread: Pick<ThreadState, "messages">,
): number | undefined {
  let latest: number | undefined;
  for (const message of thread.messages) {
    if (message.seq !== undefined && (latest ?? -1) < message.seq) {
      latest = message.seq;
    }
  }
  return latest;
}

export function getThreadTitleSourceMessage(
  thread: ThreadState,
): ThreadMessage | undefined {
  let firstMessage: ThreadMessage | undefined;

  for (const message of thread.messages) {
    if (!isHumanThreadMessage(message)) {
      continue;
    }

    if (!firstMessage) {
      firstMessage = message;
      continue;
    }

    if (message.createdAtMs < firstMessage.createdAtMs) {
      firstMessage = message;
      continue;
    }

    if (
      message.createdAtMs === firstMessage.createdAtMs &&
      message.id < firstMessage.id
    ) {
      firstMessage = message;
    }
  }

  return firstMessage;
}

export async function trimThreadMessages(
  thread: ThreadState,
  bot: Pick<BotConfig, "contextWindowTokens" | "fastModelId" | "name">,
  loadKeepAfterSeq: () => Promise<number | undefined>,
): Promise<boolean> {
  let estimatedTokens = estimateThreadMessagesTokens(thread, bot.name);
  setSpanAttributes({ "app.context_tokens_estimated": estimatedTokens });
  const triggerTokens = getThreadContextCompactionTriggerTokens(bot);
  if (estimatedTokens <= triggerTokens) return false;

  const targetTokens = calculateContextCompactionTargetTokens(triggerTokens);
  const keepAfterSeq = await loadKeepAfterSeq();
  const maxDropped = thread.messages.length - CONTEXT_MIN_LIVE_MESSAGES;
  let dropped = 0;
  while (dropped < maxDropped && estimatedTokens > targetTokens) {
    const message = thread.messages[dropped]!;
    if (
      keepAfterSeq !== undefined &&
      (message.seq === undefined || message.seq > keepAfterSeq)
    ) {
      break;
    }
    estimatedTokens -= estimateTextTokens(
      `${renderThreadMessageLine(message, bot.name, thread)}\n`,
    );
    dropped += 1;
  }
  if (dropped === 0) return false;

  thread.messages = thread.messages.slice(dropped);
  const historyFromSeq = thread.messages[0]?.seq;
  if (historyFromSeq !== undefined) {
    thread.historyFromSeq = historyFromSeq;
  }
  setSpanAttributes({
    "app.thread_messages.trimmed": dropped,
    "app.context_tokens_estimated": estimateThreadMessagesTokens(
      thread,
      bot.name,
    ),
  });
  return true;
}

export function isHumanThreadMessage(message: ThreadMessage): boolean {
  return message.role === "user" && message.author?.isBot !== true;
}

export function getThreadMessageSlackTs(
  message: ThreadMessage,
): SlackMessageTs | undefined {
  return parseSlackMessageTs(message.meta?.slackTs);
}
