import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import { isHeldInputMessage } from "@/threads/held-input";
import {
  loadSlackFiles,
  readMessageFiles,
  type SlackFiles,
} from "@/threads/message-attachments";
import { loadThreadContextCursor } from "@/threads/actions/thread-context";
import { attachmentFactLines } from "@/chat/attachments/model-input";
import { isEventThreadMessage } from "@/chat/events/actor";
import { authorAttrs, renderThreadContext } from "@/chat/input-tags";
import { setSpanAttributes } from "@/chat/logging";
import {
  threadAuthorDisplayName,
  renderThreadMessageLine,
} from "@/threads/thread-memory";
import type { ThreadMessage, ThreadState } from "@/threads/thread-state";
import { indentTagLines, renderTag } from "@sentry/junior-plugin-api";

const CONTEXT_MAX_MESSAGE_CHARS = 8_000;
const TRUNCATED_MESSAGE_NOTE =
  " [truncated: read the full Message with slackThreadRead]";
const THREAD_CONTEXT_MAX_CHARS = 60_000;
const THREAD_CONTEXT_OMITTED_NOTE =
  "Older Messages of this thread are not shown. Find them with a searchThreadEvents query, then read them with readThreadEvent.";

const LISTED_FILES_NOTE =
  "You see only the names of the attachments above, not their contents. When the request may be about one of them, open it before you answer.";
const OPEN_FILES_NOTE = {
  image:
    "Open an image with viewImage and any other file with loadAttachment, by attachment_id.",
  text: "Open a file with loadAttachment, by attachment_id. You cannot view images here, so say so when the request needs one.",
} as const;

interface ThreadContextFiles {
  canViewImages: boolean;
  slackFiles: SlackFiles;
}

function renderMessageFiles(
  message: ThreadMessage,
  slackFiles: SlackFiles | undefined,
): string[] {
  if (!slackFiles) return [];
  const { files, missing } = readMessageFiles(message.meta, slackFiles);
  return [
    ...files.map((file) =>
      renderTag("attachment", {}, [
        ...attachmentFactLines({
          filename: file.filename,
          mediaType: file.contentType,
        }),
        `attachment_id: ${file.id}`,
      ]),
    ),
    ...(missing > 0 ? [`Attachments that you cannot open: ${missing}`] : []),
  ];
}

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
  index: number,
  options: {
    assistantName: string;
    files?: ThreadContextFiles | undefined;
  },
): string {
  const { assistantName, files } = options;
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
          capMessageText(message.text),
        ),
        ...renderMessageFiles(message, files?.slackFiles),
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
  thread: ThreadState,
  options: {
    assistantName: string;
    excludeMessageIds?: readonly string[];
    files?: ThreadContextFiles | undefined;
    history?: { afterSeq?: number | undefined };
  },
): ThreadContextBlock {
  const { history } = options;
  const candidates = thread.messages.filter(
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
      first,
      options,
    ).length;
    if (chars + size > THREAD_CONTEXT_MAX_CHARS) break;
    chars += size;
    first -= 1;
  }
  const shownMessages = candidates.slice(first);
  const shown = shownMessages.map((message, index) =>
    renderThreadContextMessage(message, index + 1, options),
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
    (!history && thread.historyFromSeq !== undefined)
  ) {
    lines.push(THREAD_CONTEXT_OMITTED_NOTE);
  }
  const { files } = options;
  if (
    files &&
    shownMessages.some(
      ({ meta }) => readMessageFiles(meta, files.slackFiles).files.length > 0,
    )
  ) {
    lines.push(
      `${LISTED_FILES_NOTE} ${OPEN_FILES_NOTE[files.canViewImages ? "image" : "text"]}`,
    );
  }
  return { ...counts, text: lines.join("\n") };
}

export async function buildTurnThreadContext(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  args: {
    assistantName: string;
    canViewImages: boolean;
    conversation: ThreadState;
    threadId: string;
    excludeMessageIds: readonly string[];
    hasHistory: boolean;
    turnId: string;
  },
): Promise<string | undefined> {
  const afterSeq = args.hasHistory
    ? await loadThreadContextCursor(app, {
        threadId: args.threadId,
        turnId: args.turnId,
      })
    : undefined;
  const block = buildThreadContext(args.conversation, {
    assistantName: args.assistantName,
    excludeMessageIds: args.excludeMessageIds,
    files: {
      canViewImages: args.canViewImages,
      slackFiles: await loadSlackFiles(
        app.sql,
        args.threadId,
        args.conversation.messages.map(({ meta }) => meta),
      ),
    },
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
