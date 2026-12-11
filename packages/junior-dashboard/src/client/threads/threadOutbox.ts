import type { QueryClient } from "@tanstack/react-query";
import type {
  ActorIdentity,
  ThreadPendingMessage,
  ThreadReportEvent,
} from "@sentry/junior/api/schema";
import type { DashboardCoreData } from "../types";
import type { ArtifactComments } from "@sentry/junior/api/schema";

/** Client-owned mailbox row waiting on accept, server visibility, or retry. */
export type ThreadOutboxMessage = {
  actorIdentity?: ActorIdentity | undefined;
  createdAt: string;
  idempotencyKey: string;
  /**
   * Sent while Junior was idle and the queue was empty. The transcript shows
   * the row in place, so it does not pass through the queue first.
   */
  inline?: boolean | undefined;
  /** Client time when the accept response arrived. */
  acceptedAtMs?: number;
  message: string;
  files?: File[];
  artifactComments?: ArtifactComments;
  messageId: string;
  status: "accepted" | "failed" | "sending";
};

/** Pending mailbox row with optional client send lifecycle. */
export type ThreadMailboxMessage = ThreadPendingMessage & {
  files?: File[];
  clientStatus?: ThreadOutboxMessage["status"];
  idempotencyKey?: string;
};

/** Identity of the viewer, for the outbox rows that they send. */
export function outboxActorIdentity(
  queryClient: QueryClient,
): ActorIdentity | undefined {
  const user = queryClient.getQueryData<DashboardCoreData>([
    "dashboard",
    "core",
  ])?.me.user;
  if (!user?.email) return undefined;
  return {
    ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : undefined),
    email: user.email,
    fullName: user.name || undefined,
  };
}

/** Stable React Query key for one conversation's local send outbox. */
export function threadOutboxQueryKey(conversationId: string | undefined) {
  return ["conversation", conversationId, "outbox"] as const;
}

/** Build one optimistic outbox row for a composer submit. */
export function threadOutboxMessageForSubmit(input: {
  actorIdentity?: ActorIdentity | undefined;
  idempotencyKey: string;
  inline?: boolean;
  message: string;
  files?: File[] | undefined;
  artifactComments?: ArtifactComments | undefined;
  messageId: string;
  now?: string;
}): ThreadOutboxMessage {
  const createdAt = input.now ?? new Date().toISOString();
  return {
    actorIdentity: input.actorIdentity,
    createdAt,
    idempotencyKey: input.idempotencyKey,
    ...(input.inline ? { inline: true } : undefined),
    message: input.message,
    ...(input.files?.length ? { files: input.files } : undefined),
    ...(input.artifactComments
      ? { artifactComments: input.artifactComments }
      : undefined),
    messageId: input.messageId,
    status: "sending",
  };
}

/** Project one outbox row into the composer-attached mailbox stack. */
export function mailboxMessageFromOutbox(
  message: ThreadOutboxMessage,
): ThreadMailboxMessage {
  return {
    actorIdentity: message.actorIdentity,
    clientStatus: message.status,
    createdAt: message.createdAt,
    delivery: "interrupt",
    idempotencyKey: message.idempotencyKey,
    inboundMessageId: message.messageId,
    messageId: message.messageId,
    receivedAt: message.createdAt,
    role: "user",
    source: "web",
    text: message.message,
    ...(message.files?.length ? { files: message.files } : undefined),
    ...(message.artifactComments
      ? { artifactComments: message.artifactComments }
      : undefined),
  };
}

/**
 * Merge accepted mailbox rows with local outbox rows.
 *
 * Server rows win once present. Local rows stay visible until the server sees them
 * so a submit never depends on restoring text into the composer.
 *
 * Preserve list identity when the visible rows did not change so live polls do
 * not re-render the composer footer while the reader is typing.
 */
export function mergeThreadMailboxMessages(
  server: readonly ThreadPendingMessage[] | undefined,
  outbox: readonly ThreadOutboxMessage[] | undefined,
  previous?: readonly ThreadMailboxMessage[],
): ThreadMailboxMessage[] {
  const serverMessages = server ?? [];
  const outboxMessages = outbox ?? [];
  let next: readonly ThreadMailboxMessage[] = serverMessages;
  if (outboxMessages.length > 0) {
    const serverIds = new Set(
      serverMessages.map((message) => message.messageId),
    );
    const extras = outboxMessages
      .filter((message) => !serverIds.has(message.messageId))
      .map(mailboxMessageFromOutbox);
    if (extras.length > 0) next = [...serverMessages, ...extras];
  }
  return reuseThreadMailboxMessages(previous, next);
}

/** Keep the previous mailbox list when visible row identity is unchanged. */
export function reuseThreadMailboxMessages(
  previous: readonly ThreadMailboxMessage[] | undefined,
  next: readonly ThreadMailboxMessage[],
): ThreadMailboxMessage[] {
  if (!previous) return next as ThreadMailboxMessage[];
  if (previous === next) return previous as ThreadMailboxMessage[];
  if (previous.length !== next.length) {
    return next as ThreadMailboxMessage[];
  }
  for (let index = 0; index < previous.length; index += 1) {
    if (!sameMailboxMessage(previous[index]!, next[index]!)) {
      return next as ThreadMailboxMessage[];
    }
  }
  return previous as ThreadMailboxMessage[];
}

function sameMailboxMessage(
  left: ThreadMailboxMessage,
  right: ThreadMailboxMessage,
): boolean {
  return (
    left.inboundMessageId === right.inboundMessageId &&
    left.messageId === right.messageId &&
    left.clientStatus === right.clientStatus &&
    left.delivery === right.delivery &&
    left.text === right.text &&
    left.files === right.files &&
    JSON.stringify(left.attachments) === JSON.stringify(right.attachments) &&
    JSON.stringify(left.artifactComments) ===
      JSON.stringify(right.artifactComments) &&
    left.redacted === right.redacted &&
    left.source === right.source &&
    left.role === right.role &&
    left.createdAt === right.createdAt &&
    left.receivedAt === right.receivedAt &&
    left.idempotencyKey === right.idempotencyKey &&
    // Pending rows render actorLabel(actorIdentity) and mention names. Live
    // polls may enrich them after the first accept; keep that change visible.
    sameActorIdentity(left.actorIdentity, right.actorIdentity) &&
    sameMentions(left.mentions, right.mentions)
  );
}

function sameMentions(
  left: ThreadMailboxMessage["mentions"],
  right: ThreadMailboxMessage["mentions"],
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((person, index) => sameActorIdentity(person, right[index]));
}

function sameActorIdentity(
  left: ThreadMailboxMessage["actorIdentity"],
  right: ThreadMailboxMessage["actorIdentity"],
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.avatarUrl === right.avatarUrl &&
    left.email === right.email &&
    left.fullName === right.fullName &&
    left.slackUserId === right.slackUserId &&
    left.slackUserName === right.slackUserName
  );
}

/** True while an outbox row belongs in the transcript instead of the queue. */
export function isInlineOutboxMessage(message: ThreadOutboxMessage): boolean {
  // A failed send moves to the queue, which owns the retry action.
  return Boolean(message.inline) && message.status !== "failed";
}

/** Ids of history Messages and of the input that started each Turn. */
function historyMessageIds(events: readonly ThreadReportEvent[]): {
  messageIds: Set<string>;
  turnInputIds: Set<string>;
} {
  const messageIds = new Set<string>();
  const turnInputIds = new Set<string>();
  for (const event of events) {
    if (event.data.type === "message") messageIds.add(event.data.messageId);
    if (event.data.type === "turn_lifecycle" && event.data.state === "started")
      for (const id of event.data.inputMessageIds ?? []) turnInputIds.add(id);
  }
  return { messageIds, turnInputIds };
}

/**
 * Drop local sends that one server snapshot already shows.
 *
 * A queued row leaves when the mailbox or history has it. An inline row stays
 * while the mailbox lists it. The server writes the mailbox before it accepts
 * a send, and the snapshot reads the mailbox before history. So when a mailbox
 * read that started after the accept has neither copy, the send was removed,
 * or it is in history before the loaded events. Events hold only the latest
 * window, which can move past a send while the app is in the background.
 */
export function settleThreadOutboxMessages(
  current: ThreadOutboxMessage[],
  snapshot: {
    events: readonly ThreadReportEvent[];
    /** Client time when the snapshot started its mailbox read. */
    mailboxReadAtMs?: number | undefined;
    queued: readonly ThreadPendingMessage[];
  },
): ThreadOutboxMessage[] {
  const queuedIds = new Set(
    snapshot.queued.map((message) => message.messageId),
  );
  const { messageIds, turnInputIds } = historyMessageIds(snapshot.events);
  const settle = (
    message: ThreadOutboxMessage,
  ): ThreadOutboxMessage | undefined => {
    const queued = queuedIds.has(message.messageId);
    // A Turn joins several sends into the Message of the first one, so a
    // joined send has only its Turn input id. The Turn starts before the
    // mailbox drops the send. Until then, keep the row, or the mailbox copy
    // would show in the queue.
    const read =
      messageIds.has(message.messageId) ||
      (!queued && turnInputIds.has(message.messageId));
    if (read) return undefined;
    if (queued) return isInlineOutboxMessage(message) ? message : undefined;
    const settled =
      message.acceptedAtMs !== undefined &&
      snapshot.mailboxReadAtMs !== undefined &&
      snapshot.mailboxReadAtMs > message.acceptedAtMs;
    return settled ? undefined : message;
  };
  const next = current.flatMap((message) => settle(message) ?? []);
  const unchanged =
    next.length === current.length &&
    next.every((message, index) => message === current[index]);
  return unchanged ? current : next;
}

/**
 * Split pending rows between the queue and the transcript.
 *
 * Inline rows prefer the server copy once the mailbox has it, so attachments
 * and identity match what the queue would show.
 */
export function splitInlineMailboxMessages(
  merged: readonly ThreadMailboxMessage[],
  server: readonly ThreadPendingMessage[] | undefined,
  outbox: readonly ThreadOutboxMessage[],
): {
  inline: ThreadMailboxMessage[];
  queued: ThreadMailboxMessage[];
} {
  const inlineRows = outbox.filter(isInlineOutboxMessage);
  if (inlineRows.length === 0) {
    return { inline: [], queued: merged as ThreadMailboxMessage[] };
  }
  const inlineIds = new Set(inlineRows.map((message) => message.messageId));
  const serverById = new Map(
    (server ?? []).map((message) => [message.messageId, message]),
  );
  return {
    inline: inlineRows.map(
      (message) =>
        serverById.get(message.messageId) ?? mailboxMessageFromOutbox(message),
    ),
    queued: merged.filter((message) => !inlineIds.has(message.messageId)),
  };
}

/** Append or replace one outbox row by idempotency key. */
export function upsertThreadOutboxMessage(
  current: readonly ThreadOutboxMessage[] | undefined,
  message: ThreadOutboxMessage,
): ThreadOutboxMessage[] {
  const rows = current ?? [];
  const index = rows.findIndex(
    (row) => row.idempotencyKey === message.idempotencyKey,
  );
  if (index < 0) return [...rows, message];
  const next = rows.slice();
  next[index] = message;
  return next;
}

/** Keep the local row until a server snapshot contains the accepted Message. */
export function acceptThreadOutboxMessage(
  current: readonly ThreadOutboxMessage[] | undefined,
  idempotencyKey: string,
  messageId: string,
): ThreadOutboxMessage[] {
  return (current ?? []).map((message) =>
    message.idempotencyKey === idempotencyKey
      ? { ...message, acceptedAtMs: Date.now(), messageId, status: "accepted" }
      : message,
  );
}

/** Mark one outbox row failed after the accept request errors. */
export function failThreadOutboxMessage(
  current: readonly ThreadOutboxMessage[] | undefined,
  idempotencyKey: string,
): ThreadOutboxMessage[] {
  return (current ?? []).map((message) =>
    message.idempotencyKey === idempotencyKey
      ? { ...message, status: "failed" }
      : message,
  );
}

const EMPTY_MESSAGE_IDS: readonly string[] = [];

/** Ids of the messages in history, for de-dupe against the mailbox. */
export function committedMessageIds(
  events: readonly ThreadReportEvent[] | undefined,
): readonly string[] {
  if (!events) return EMPTY_MESSAGE_IDS;
  const ids: string[] = [];
  for (const event of events) {
    if (event.data.type === "message") ids.push(event.data.messageId);
  }
  return ids;
}
