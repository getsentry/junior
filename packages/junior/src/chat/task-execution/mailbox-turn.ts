import type { AppContext } from "@/app/context-types";
import pLimit from "p-limit";
import { FAN_OUT_CONCURRENCY, mapBounded } from "@/fan-out";
import {
  createEventSource,
  createLocalSource,
  createWebSource,
  type Source,
} from "@sentry/junior-plugin-api";
import { createActor, type Actor, type WebActor } from "@/chat/actor";
import type { ThreadPrivacy } from "@/chat/thread-privacy";
import type { CredentialContext } from "@/chat/credentials/context";
import type { Location } from "@/threads/location";
import type { ThreadAuthor, ThreadMessage } from "@/chat/state/thread";
import {
  getStoredTurnFields,
  getTurnRecord,
  listTurnSummaries,
  type StoredTurnFields,
  type TurnRecord,
  type TurnSummary,
} from "@/chat/task-execution/checkpoint";
import {
  isEventThreadMessage,
  EVENT_MESSAGE_AUTHOR,
  EVENT_SYSTEM_ACTOR,
} from "@/chat/events/actor";
import { isEventMailboxMetadata } from "@/chat/events/mailbox-metadata";
import type { InboundMessage } from "@/chat/task-execution/store";
import {
  isParentMessageAuthor,
  parentMessageAuthor,
} from "@/chat/child-agents/parent-message";
import { readParentMessage } from "@/chat/child-agents/parent-message-input";
import type { ThreadWorkerContext } from "@/chat/task-execution/worker";
import { legacyWebMailboxMetadataSchema } from "@/threads/web-mailbox";

export type MailboxTurnInput = {
  actor: Actor;
  author: ThreadAuthor;
  credentialContext?: CredentialContext;
  message: InboundMessage;
  requestText?: string;
  source: Source;
};

export type TurnInputFacts = Pick<
  MailboxTurnInput,
  "actor" | "author" | "source"
>;

/*
 * TODO(dcramer): Remove Actor and Source reconstruction from the saved Message
 * after no deployed Turn cursor can omit either field.
 */
export function turnInputFactsFromThreadMessage(
  message: ThreadMessage,
  args: {
    conversationId: string;
    location?: Location | undefined;
    savedActor?: Actor | undefined;
    savedSource?: Source | undefined;
    visibility?: ThreadPrivacy | undefined;
  },
): TurnInputFacts | undefined {
  if (isParentMessageAuthor(message.author)) {
    return args.savedActor && args.savedSource
      ? {
          actor: args.savedActor,
          author: message.author!,
          source: args.savedSource,
        }
      : undefined;
  }
  if (isEventThreadMessage(message)) {
    return {
      actor: args.savedActor ?? EVENT_SYSTEM_ACTOR,
      author: message.author ?? EVENT_MESSAGE_AUTHOR,
      source:
        args.savedSource ??
        (args.location
          ? createWebSource(
              args.conversationId,
              args.visibility === "private" ? "private" : "public",
            )
          : createLocalSource(args.conversationId)),
    };
  }
  const actor =
    args.savedActor ??
    createActor(message.author, {
      platform: "web",
      userId: message.author?.userId,
    });
  if (actor?.platform !== "web") {
    return undefined;
  }
  return {
    actor,
    author: message.author ?? { userId: actor.userId },
    source:
      args.savedSource?.kind === "web"
        ? args.savedSource
        : createWebSource(
            args.conversationId,
            args.visibility === "private" ? "private" : "public",
          ),
  };
}

export function sourceFromTurnInput(args: {
  conversationId: string;
  source: Source;
  visibility?: ThreadPrivacy | undefined;
}): Source {
  if (args.source.kind === "web") {
    return createWebSource(
      args.conversationId,
      args.visibility === "private" ? "private" : "public",
    );
  }
  return args.source;
}

function hasEventActor(actors: readonly Actor[] | undefined): boolean {
  return Boolean(
    actors?.some(
      (actor) =>
        actor.platform === "system" && actor.name === EVENT_SYSTEM_ACTOR.name,
    ),
  );
}

async function getActiveThreadTurnId(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  conversationId: string,
): Promise<string | undefined> {
  const summaries = await listTurnSummaries(app, conversationId);
  /*
   * TODO(dcramer): Remove the surface check after Turn checkpoints store
   * Source.kind and web Turn lookup reads it. Agent dispatch also writes the
   * "api" surface, so its Turns must be excluded by dispatchId until then.
   */
  const active = summaries.filter(
    (summary) =>
      summary.surface === "api" &&
      !summary.dispatchId &&
      (summary.state === "paused" || summary.state === "running"),
  );
  if (active.length > 1) {
    throw new Error(
      `Conversation ${conversationId} has multiple active web turns`,
    );
  }
  const turnId = active[0]?.turnId;
  if (!turnId) return undefined;
  const record = await getTurnRecord(app, conversationId, turnId);
  return record &&
    (record.source?.kind === "web" ||
      (!record.source && record.surface === "api")) &&
    !record.dispatchId &&
    (record.state === "paused" || record.state === "running")
    ? turnId
    : undefined;
}

export async function listActiveMailboxTurns(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  conversationId: string,
): Promise<TurnRecord[]> {
  const summaries = (await listTurnSummaries(app, conversationId)).filter(
    isOpenTurnSummary,
  );
  const stored = await getStoredTurnFields(app, summaries);
  const candidates = summaries.filter((_summary, index) => {
    const fields = stored[index];
    return (
      fields !== undefined &&
      (isActiveMailboxTurn(fields) ||
        (!fields.source && fields.surface !== "api"))
    );
  });
  return (
    await mapBounded(candidates, (summary) =>
      getTurnRecord(app, conversationId, summary.turnId),
    )
  ).filter(
    (record): record is TurnRecord =>
      record !== undefined && isActiveMailboxTurn(record),
  );
}

export async function listActiveMailboxTurnIds(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  conversationIds: readonly string[],
): Promise<Map<string, string[]>> {
  const limit = pLimit(FAN_OUT_CONCURRENCY);
  const summaries = (
    await Promise.all(
      conversationIds.map((conversationId) =>
        limit(() => listTurnSummaries(app, conversationId)),
      ),
    )
  ).flatMap((list) => list.filter(isOpenTurnSummary));
  const stored = await getStoredTurnFields(app, summaries);
  const turnIds = new Map<string, string[]>(
    conversationIds.map((conversationId) => [conversationId, []]),
  );
  await Promise.all(
    summaries.map((summary, index) =>
      limit(async () => {
        const fields = stored[index];
        const turn =
          fields && !fields.source && fields.surface !== "api"
            ? await getTurnRecord(app, summary.conversationId, summary.turnId)
            : fields;
        if (turn && isActiveMailboxTurn(turn)) {
          turnIds.get(summary.conversationId)?.push(summary.turnId);
        }
      }),
    ),
  );
  return turnIds;
}

function isOpenTurnSummary(summary: TurnSummary): boolean {
  return (
    !summary.dispatchId &&
    (summary.state === "paused" || summary.state === "running")
  );
}

/*
 * TODO(dcramer): Remove the legacy surface and Actor checks after deployed Turn
 * cursors all store Source.kind.
 */
function isActiveMailboxTurn(
  record: StoredTurnFields & Partial<Pick<TurnRecord, "actors">>,
): boolean {
  return (
    !record.dispatchId &&
    (record.source?.kind === "web" ||
      record.source?.kind === "event" ||
      record.source?.kind === "parent_message" ||
      (!record.source &&
        (record.surface === "api" || hasEventActor(record.actors)))) &&
    (record.state === "paused" || record.state === "running")
  );
}

async function getActiveMailboxTurnId(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  conversationId: string,
): Promise<string | undefined> {
  const active = await listActiveMailboxTurns(app, conversationId);
  if (active.length > 1) {
    throw new Error(
      `Conversation ${conversationId} has multiple active mailbox Turns`,
    );
  }
  return active[0]?.turnId;
}

export async function getAuthPausedThreadTurnId(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  conversationId: string,
): Promise<string | undefined> {
  const turnId = await getActiveThreadTurnId(app, conversationId);
  if (!turnId) return undefined;
  const record = await getTurnRecord(app, conversationId, turnId);
  return record?.state === "paused" && record.resumeReason === "auth"
    ? turnId
    : undefined;
}

export function webMessageAuthor(actor: WebActor): ThreadAuthor {
  return {
    email: actor.email,
    ...(actor.fullName ? { fullName: actor.fullName } : undefined),
    userId: actor.userId,
    ...(actor.userName ? { userName: actor.userName } : undefined),
  };
}

function parseWebMessages(
  messages: readonly InboundMessage[],
): MailboxTurnInput[] {
  if (messages.length === 0) {
    return [];
  }
  const parsed = messages.map((message) => ({
    message,
    metadata: legacyWebMailboxMetadataSchema.safeParse(message.input.metadata),
  }));
  if (parsed.every((entry) => !entry.metadata.success)) {
    return [];
  }
  if (parsed.some((entry) => !entry.metadata.success)) {
    throw new Error("A Turn cannot combine different kinds of input");
  }
  return parsed.map((entry) => {
    if (!entry.metadata.success) {
      throw new Error("User message has invalid metadata");
    }
    const metadata = entry.metadata.data;
    const actor: WebActor = {
      platform: "web",
      userId: metadata.authorUserId,
      email: metadata.authorEmail.trim().toLowerCase(),
      ...(metadata.authorFullName
        ? { fullName: metadata.authorFullName }
        : undefined),
      ...(metadata.authorUserName
        ? { userName: metadata.authorUserName }
        : undefined),
    };
    return {
      actor,
      author: webMessageAuthor(actor),
      message: entry.message,
      source: createWebSource(entry.message.conversationId),
    };
  });
}

export const EVENT_WAIT_PER_EXTRA_MESSAGE_MS = 5_000;
export const EVENT_MAX_WAIT_MS = 60_000;

export function getEventBatchDelayMs(
  messages: readonly InboundMessage[],
  eventWaitMs: number,
  nowMs = Date.now(),
): number {
  const first = messages[0];
  if (!first || !isEventMailboxMetadata(first.input.metadata)) {
    return 0;
  }
  const waitMs = eventBatchWaitMs(messages.length, eventWaitMs);
  return Math.max(0, first.receivedAtMs + waitMs - nowMs);
}

export function eventBatchWaitMs(count: number, eventWaitMs: number): number {
  return Math.min(
    EVENT_MAX_WAIT_MS,
    eventWaitMs + EVENT_WAIT_PER_EXTRA_MESSAGE_MS * (count - 1),
  );
}

function parseEventMessages(
  messages: readonly InboundMessage[],
): MailboxTurnInput[] {
  if (messages.length === 0) {
    return [];
  }
  if (
    !messages.every(
      (message) =>
        message.source === "event" &&
        isEventMailboxMetadata(message.input.metadata),
    )
  ) {
    return [];
  }
  return messages.map((message) => {
    if (!isEventMailboxMetadata(message.input.metadata)) {
      throw new Error("Event has invalid metadata");
    }
    return {
      actor: EVENT_SYSTEM_ACTOR,
      author: EVENT_MESSAGE_AUTHOR,
      message,
      source: createEventSource({
        eventKey: message.input.metadata.event.eventKey,
        eventType: message.input.metadata.event.eventType,
        identifier: message.input.metadata.event.identifier,
        namespace: message.input.metadata.event.namespace,
      }),
    };
  });
}

function parseParentMessages(
  messages: readonly InboundMessage[],
): MailboxTurnInput[] {
  const parentMessages = messages.map(readParentMessage);
  if (
    parentMessages.length === 0 ||
    parentMessages.some((parentMessage) => !parentMessage)
  ) {
    return [];
  }
  return messages.map((message, index) => {
    const parentMessage = parentMessages[index]!;
    return {
      actor: parentMessage.actor,
      author: parentMessageAuthor(parentMessage.parentConversationId),
      ...(parentMessage.credentialContext
        ? { credentialContext: parentMessage.credentialContext }
        : undefined),
      message,
      source: { kind: "parent_message" },
    };
  });
}

export type MailboxTurnWork =
  | { kind: "mailbox"; batch: MailboxTurnInput[] }
  | { kind: "resume"; turnId: string };

export async function resolveMailboxTurnWork(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  context: ThreadWorkerContext,
): Promise<MailboxTurnWork | undefined> {
  const batch = parseWebMessages(context.attempt.messages);
  if (batch.length > 0) {
    return { kind: "mailbox", batch };
  }
  const resourceBatch = parseEventMessages(context.attempt.messages);
  if (resourceBatch.length > 0) {
    return { kind: "mailbox", batch: resourceBatch };
  }
  const parentBatch = parseParentMessages(context.attempt.messages);
  if (parentBatch.length > 0) {
    return { kind: "mailbox", batch: parentBatch };
  }
  if (context.attempt.messages.length > 0) {
    return undefined;
  }

  const turnId = await getActiveMailboxTurnId(app, context.conversationId);
  return turnId ? { kind: "resume", turnId } : undefined;
}
