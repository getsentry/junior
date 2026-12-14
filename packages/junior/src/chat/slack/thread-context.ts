import type { AppContext } from "@/app/context-types";
import { isHeldInputMessage } from "@/threads/held-input";
import { loadThreadContextCursor } from "@/threads/thread-context";
import { isEventThreadMessage } from "@/chat/events/actor";
import { authorAttrs, renderThreadContext } from "@/chat/input-tags";
import { setSpanAttributes } from "@/chat/logging";
import {
  threadAuthorDisplayName,
  renderThreadMessageLine,
} from "@/chat/services/thread-memory";
import type { ThreadMessage, ThreadState } from "@/chat/state/thread";
import { indentTagLines, renderTag } from "@sentry/junior-plugin-api";

const CONTEXT_MAX_MESSAGE_CHARS = 8_000;
const TRUNCATED_MESSAGE_NOTE =
  " [truncated: read the full Message with slackThreadRead]";
const THREAD_CONTEXT_MAX_CHARS = 60_000;
const THREAD_CONTEXT_OMITTED_NOTE =
  "Older Messages of this thread are not shown. Find them with a searchConversationEvents query, then read them with readConversationEvent.";

function isTakeOrDismissOnly(message: ThreadMessage): boolean {
  const changes = message.meta?.reviewItemChanges;
  return Boolean(
    changes?.length &&
    changes.every(
      (change) => change.kind === "taken" || change.kind === "dismissed",
    ),
  );
}

function capMessageText(text: string): string {
  const compact = text.replace(/\s+/g, " ");
  return compact.length > CONTEXT_MAX_MESSAGE_CHARS
    ? `${compact.slice(0, CONTEXT_MAX_MESSAGE_CHARS)}${TRUNCATED_MESSAGE_NOTE}`
    : compact;
}

function renderThreadContextMessage(
  message: ThreadMessage,
  conversation: ThreadState,
  index: number,
  assistantName: string,
): string {
  return indentTagLines(
    renderTag(
      "message",
      {
        index,
        sent_at: new Date(message.createdAtMs).toISOString(),
        role: message.role,
        ...authorAttrs({
          authorId: message.author?.userId,
          authorName: threadAuthorDisplayName(message, assistantName),
        }),
        slack_ts: message.meta?.slackTs,
      },
      [
        renderThreadMessageLine(
          message,
          assistantName,
          conversation,
          capMessageText(message.text),
        ),
      ],
    ),
    "  ",
  );
}

function isUntaggedThreadMessage(message: ThreadMessage): boolean {
  return (
    message.role === "user" &&
    !message.meta?.explicitMention &&
    !isEventThreadMessage(message)
  );
}

interface ThreadContextBlock {
  text?: string;
  shownMessages: number;
  omittedMessages: number;
}

export function buildThreadContext(
  conversation: ThreadState,
  options: {
    assistantName: string;
    excludeMessageIds?: readonly string[];
    history?: { afterSeq?: number | undefined };
  },
): ThreadContextBlock {
  const { history } = options;
  const candidates = conversation.messages.filter(
    (entry) =>
      !options.excludeMessageIds?.includes(entry.id) &&
      !isTakeOrDismissOnly(entry) &&
      !isHeldInputMessage(entry) &&
      (!history ||
        (isUntaggedThreadMessage(entry) &&
          (history.afterSeq === undefined ||
            entry.seq === undefined ||
            entry.seq > history.afterSeq))),
  );
  let first = candidates.length;
  let chars = 0;
  while (first > 0) {
    const size = renderThreadContextMessage(
      candidates[first - 1]!,
      conversation,
      first,
      options.assistantName,
    ).length;
    if (chars + size > THREAD_CONTEXT_MAX_CHARS) break;
    chars += size;
    first -= 1;
  }
  const shown = candidates
    .slice(first)
    .map((message, index) =>
      renderThreadContextMessage(
        message,
        conversation,
        index + 1,
        options.assistantName,
      ),
    );
  const counts = {
    shownMessages: shown.length,
    omittedMessages: candidates.length - shown.length,
  };
  if (shown.length === 0) {
    return counts;
  }
  const lines = [renderThreadContext(shown)];
  if (
    shown.length < candidates.length ||
    (!history && conversation.historyFromSeq !== undefined)
  ) {
    lines.push(THREAD_CONTEXT_OMITTED_NOTE);
  }
  return { ...counts, text: lines.join("\n") };
}

export async function buildTurnThreadContext(
  app: Pick<AppContext, "stores">,
  args: {
    assistantName: string;
    conversation: ThreadState;
    conversationId: string;
    excludeMessageIds: readonly string[];
    hasHistory: boolean;
    turnId: string;
  },
): Promise<string | undefined> {
  const afterSeq = args.hasHistory
    ? await loadThreadContextCursor(app, {
        conversationId: args.conversationId,
        turnId: args.turnId,
      })
    : undefined;
  const block = buildThreadContext(args.conversation, {
    assistantName: args.assistantName,
    excludeMessageIds: args.excludeMessageIds,
    ...(args.hasHistory ? { history: { afterSeq } } : undefined),
  });
  setSpanAttributes({
    "app.thread_context.chars": block.text?.length ?? 0,
    "app.thread_context.shown_messages": block.shownMessages,
    "app.thread_context.omitted_messages": block.omittedMessages,
    "app.thread_context.cursor": !args.hasHistory
      ? "no_history"
      : afterSeq === undefined
        ? "missing"
        : "found",
  });
  return block.text;
}
