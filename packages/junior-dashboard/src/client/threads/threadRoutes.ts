import type { ThreadReportEvent } from "@sentry/junior/api/schema";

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

export function threadUrl(threadId: string): string {
  return `${window.location.origin}${threadPath(threadId)}`;
}

export type ReplyFocusState = {
  compose?: true | undefined;
  draftFrom?: string | undefined;
  focusReply: true;
};

export const FOCUS_REPLY_STATE = { focusReply: true } as const;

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

export const OPEN_EVENT_LOG_STATE = { eventLog: true } as const;

export function readOpenEventLog(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    "eventLog" in state &&
    state.eventLog === true
  );
}

export const THREAD_PATH = /^\/conversations\/[^/]+$/;

export const COMPOSER_PATH = "/conversations/new";

export function isNewThreadPath(pathname: string): boolean {
  return pathname === "/" || pathname === COMPOSER_PATH;
}

export const THREAD_EVENT_PARAM = "event";

export function parseThreadEventSeq(
  value: string | null | undefined,
): number | undefined {
  return value && /^\d+$/.test(value) ? Number(value) : undefined;
}

export function transcriptRowAnchor(seq: number): string {
  return `event-${seq}`;
}

export function parseTranscriptRowHash(hash: string): number | undefined {
  return parseThreadEventSeq(/^#event-(\d+)$/.exec(hash)?.[1]);
}

export const THREAD_REVIEW_PARAM = "review";
export const THREAD_REVIEW_OPEN = "open";

export const THREAD_TURN_PARAM = "turn";

export const THREAD_MESSAGE_PARAM = "message";

export const THREAD_ASK_PARAM = "ask";

export const THREAD_PREVIEW_PARAM = "preview";

export const THREAD_PREVIEW_EDIT_PARAM = "edit";

export function messageEventSeq(
  events: readonly ThreadReportEvent[] | undefined,
  messageId: string,
): number | undefined {
  return events?.find(
    ({ data }) => data.type === "message" && data.messageId === messageId,
  )?.seq;
}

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
