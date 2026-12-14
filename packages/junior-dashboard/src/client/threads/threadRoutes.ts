import type { ThreadReportEvent } from "@sentry/junior/api/schema";

/**
 * Build the dashboard route for a conversation id. An `askItemId` shows the
 * transcript record of that Inbox item. A `turnId` opens the start of that
 * Turn in the event log. A `messageId` shows that Message in the transcript.
 * `inboxItems` opens the Inbox items panel.
 */
export function threadPath(
  threadId: string,
  options?: {
    askItemId?: string | undefined;
    messageId?: string | undefined;
    inboxItems?: boolean;
    turnId?: string | undefined;
  },
): string {
  const path = `/conversations/${encodeURIComponent(threadId)}`;
  const params = new URLSearchParams();
  if (options?.askItemId) {
    params.set(THREAD_ASK_PARAM, options.askItemId);
  }
  if (options?.turnId) params.set(THREAD_TURN_PARAM, options.turnId);
  if (options?.messageId) {
    params.set(THREAD_MESSAGE_PARAM, options.messageId);
  }
  if (options?.inboxItems) {
    params.set(THREAD_REVIEW_PARAM, THREAD_REVIEW_OPEN);
  }
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

/** The same-origin link of a Conversation, as message text holds it. */
export function threadUrl(threadId: string): string {
  return `${window.location.origin}${threadPath(threadId)}`;
}

/**
 * Navigation state that asks the opened Conversation to focus its reply box.
 * `draftFrom` names the draft of a composer the reader typed in before the
 * page opened. The reply box takes its text.
 */
export type ReplyFocusState = {
  /** The reader asked to type, so the reply box takes focus on touch too. */
  compose?: true | undefined;
  draftFrom?: string | undefined;
  focusReply: true;
};

/** Ask the opened Conversation to focus its reply box. */
export const FOCUS_REPLY_STATE = { focusReply: true } as const;

/** Read the reply focus that navigation state asks for, if any. */
export function readReplyFocus(state: unknown): ReplyFocusState | undefined {
  if (
    typeof state !== "object" ||
    state === null ||
    !("focusReply" in state) ||
    state.focusReply !== true
  ) {
    return undefined;
  }
  return {
    compose: "compose" in state && state.compose === true ? true : undefined,
    draftFrom:
      "draftFrom" in state && typeof state.draftFrom === "string"
        ? state.draftFrom
        : undefined,
    focusReply: true,
  };
}

/** Navigation state that opens the Conversation at its event log. */
export const OPEN_EVENT_LOG_STATE = { eventLog: true } as const;

/** True when navigation state asks for the event log. */
export function readOpenEventLog(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    "eventLog" in state &&
    state.eventLog === true
  );
}

/** Match the router path of one Conversation page, with no query. */
export const THREAD_PATH = /^\/conversations\/[^/]+$/;

/**
 * The composer for a new Conversation, which "+" opens. Its home
 * is the Inbox.
 */
export const COMPOSER_PATH = "/conversations/new";

/** True when the path shows the dashboard home page or the composer. */
export function isNewThreadPath(pathname: string): boolean {
  return pathname === "/" || pathname === COMPOSER_PATH;
}

/** Query param that opens one event log entry by its sequence number. */
export const THREAD_EVENT_PARAM = "event";

/** Read a linked event sequence number. Ignore values that are not one. */
export function parseThreadEventSeq(
  value: string | null | undefined,
): number | undefined {
  return value && /^\d+$/.test(value) ? Number(value) : undefined;
}

/**
 * The anchor of a transcript row: `#event-<seq>`, with the seq of the last
 * event in the row. A link to any event seq shows the row that holds it.
 */
export function transcriptRowAnchor(seq: number): string {
  return `event-${seq}`;
}

/** Read the event seq of a `#event-<seq>` transcript row link. */
export function parseTranscriptRowHash(hash: string): number | undefined {
  return parseThreadEventSeq(/^#event-(\d+)$/.exec(hash)?.[1]);
}

/** Query param that opens the Inbox items panel of a Conversation. */
export const THREAD_REVIEW_PARAM = "review";
export const THREAD_REVIEW_OPEN = "open";

/** Query param that opens the start of one Turn in the event log. */
export const THREAD_TURN_PARAM = "turn";

/** Query param that shows one Message in the transcript by its id. */
export const THREAD_MESSAGE_PARAM = "message";

/** Query param that shows the transcript record of one Inbox item. */
export const THREAD_ASK_PARAM = "ask";

/** Query param that opens one artifact's dev preview by its slug. */
export const THREAD_PREVIEW_PARAM = "preview";

/** Query param that opens that artifact to edit, not its live version. */
export const THREAD_PREVIEW_EDIT_PARAM = "edit";

/** Find the sequence number of the event that stored a Message. */
export function messageEventSeq(
  events: readonly ThreadReportEvent[] | undefined,
  messageId: string,
): number | undefined {
  return events?.find(
    ({ data }) => data.type === "message" && data.messageId === messageId,
  )?.seq;
}

/** Find the sequence number of the event that started a Turn. */
export function turnStartedEventSeq(
  events: readonly ThreadReportEvent[] | undefined,
  turnId: string,
): number | undefined {
  return events?.find(
    ({ data }) =>
      data.type === "turn_lifecycle" &&
      data.state === "started" &&
      data.turnId === turnId,
  )?.seq;
}
