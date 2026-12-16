import type { StateAdapter } from "chat";
import {
  compactionReplacementSchema,
  type CompactionReplacement,
} from "@/chat/services/compaction-event";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  lt,
  lte,
  sql,
} from "drizzle-orm";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import {
  threadEventDataSchema,
  decodeStoredThreadEvent,
  newThreadEventSchema,
  type ThreadEvent,
  type ThreadEventPage,
  type ThreadEventQuery,
  type ThreadEventStore,
  type ThreadEventData,
  type HistoryReplacementResult,
  type KnownThreadEventType,
  type MessageHistory,
  type MessagesSummarizedEvent,
  type NewThreadEvent,
} from "../history";
import { ensureThreadRow } from "./thread-row";
import { refreshLastMessageAt } from "./last-message";
import {
  resolveEventActorIdentityId,
  stripPayloadAuthorIdentityId,
} from "./event-actor";
import {
  juniorIdentities,
  juniorLeadRequests,
  juniorThreadEvents,
  juniorThreads,
} from "@/db/schema";
import { isLead } from "../kind-behavior";
import {
  encodeAgentHistoryPayload,
  isAgentHistoryData,
} from "@/core/history/rows";
import { restoreArchivedPath } from "./thread-tree";
import { withHistoryBaseRows } from "@/core/history/base";
import { withThreadEventLock } from "@/thread-events/lock";
import {
  insertEventRows,
  insertHistoryReplacementRow,
  readEventCursor,
  unseenEvents,
  type NewEventRow,
} from "@/thread-events/store";
import { touchThreadDetail } from "./detail-version";
import { writeMessageLinks } from "./message-links";
import {
  eventStatus,
  setThreadStatus,
  type ThreadStatusWrite,
} from "./stored-status";
import { recordThreadParticipant, rootThreadIsArchived } from "./participants";

type ThreadEventRow = typeof juniorThreadEvents.$inferSelect;
type PersistedThreadEvent = {
  data: ThreadEventData;
  idempotencyKey?: string | undefined;
  createdAtMs: number;
};

const MODEL_HOST_EVENT_TYPES = ["authorization_completed"] as const;

const messageHistoryEventTypes = [
  "message",
  "message_updated",
  "message_handled",
] as const;

function eventAddressesJunior(data: ThreadEventData): boolean {
  return data.type === "message" && data.meta?.["explicitMention"] !== false;
}

function eventUnarchivesThread(data: ThreadEventData): boolean {
  if (data.type !== "message") {
    return false;
  }
  if (data.role !== "user") return false;
  const meta = data.meta;
  if (!meta) return true;
  if (typeof meta["eventType"] === "string" && meta["eventType"].length > 0) {
    return false;
  }
  const author = meta["author"];
  if (
    author &&
    typeof author === "object" &&
    !Array.isArray(author) &&
    (author as { isBot?: unknown }).isBot === true
  ) {
    return false;
  }
  return true;
}

export function encodeEventPayload(data: ThreadEventData): {
  schemaVersion: number;
  payload: Record<string, unknown>;
} {
  if (isAgentHistoryData(data)) return encodeAgentHistoryPayload(data);
  const { type: _, ...payload } = data;
  return { schemaVersion: 1, payload };
}

function rowFromEvent(
  event: PersistedThreadEvent,
  actorIdentityId?: string,
): NewEventRow {
  const stripped = stripPayloadAuthorIdentityId(event.data);
  const data = threadEventDataSchema.parse(stripped);
  const encoded = encodeEventPayload(data);
  return {
    type: data.type,
    schemaVersion: encoded.schemaVersion,
    payload: encoded.payload,
    idempotencyKey: event.idempotencyKey,
    actorIdentityId,
    createdAtMs: event.createdAtMs,
  };
}

export async function readThreadEventRows(
  db: JuniorDatabase,
  threadId: string,
): Promise<ThreadEventRow[]> {
  return await db
    .select()
    .from(juniorThreadEvents)
    .where(eq(juniorThreadEvents.threadId, threadId))
    .orderBy(asc(juniorThreadEvents.seq));
}

export function eventFromRow(row: ThreadEventRow): ThreadEvent {
  const payload =
    row.actorIdentityId &&
    typeof row.payload === "object" &&
    row.payload !== null &&
    !Array.isArray(row.payload) &&
    (row.type === "message" || row.type === "message_updated") &&
    !("authorIdentityId" in row.payload)
      ? { ...row.payload, authorIdentityId: row.actorIdentityId }
      : row.payload;
  return decodeStoredThreadEvent({
    schemaVersion: row.schemaVersion,
    seq: row.seq,
    historyVersion: row.historyVersion,
    ...(row.idempotencyKey
      ? { idempotencyKey: row.idempotencyKey }
      : undefined),
    createdAtMs: row.createdAt.getTime(),
    type: row.type,
    payload,
  });
}

function messagesSummarizedEventFromRow(
  row: ThreadEventRow,
): MessagesSummarizedEvent {
  const event = eventFromRow(row);
  if (event.schemaVersion !== 1 || event.data.type !== "messages_summarized") {
    throw new Error(
      "Message compaction row did not decode as messages_summarized",
    );
  }
  return { ...event, schemaVersion: 1, data: event.data };
}

class SqlThreadEventStore implements ThreadEventStore {
  private readonly executor: JuniorSqlDatabase;
  private readonly app: { state: StateAdapter };

  constructor(executor: JuniorSqlDatabase, state: StateAdapter) {
    this.executor = executor;
    this.app = { state };
  }

  async append(
    threadId: string,
    events: NewThreadEvent[],
    options: {
      activity?: "preserve";
      status?: ThreadStatusWrite;
    } = {},
  ): Promise<Array<Pick<ThreadEvent, "seq" | "historyVersion">>> {
    const parsed = events.map((event) => newThreadEventSchema.parse(event));
    if (parsed.length === 0) {
      return [];
    }
    return withThreadEventLock(this.executor, threadId, async () => {
      const pending = await unseenEvents(this.executor, threadId, parsed);
      if (pending.length === 0) {
        return [];
      }
      const newestCreatedAtMs = Math.max(
        ...pending.map((event) => event.createdAtMs),
      );
      const cursor = await readEventCursor(this.executor, threadId);
      await ensureThreadRow(this.executor, threadId, newestCreatedAtMs, {
        ...options,
        events: {
          nextSeq: cursor.nextSeq,
          types: pending.map((event) => event.data.type),
        },
      });
      const newRows: NewEventRow[] = [];
      /* oxlint-disable no-await-in-loop -- Writes share the caller's executor and follow event order. */
      for (const event of pending) {
        const actorIdentityId = await resolveEventActorIdentityId(
          this.app,
          this.executor,
          {
            conversationId: threadId,
            data: event.data,
            nowMs: event.createdAtMs,
          },
        );
        newRows.push(rowFromEvent(event, actorIdentityId));
      }
      /* oxlint-enable no-await-in-loop */
      const rows = await insertEventRows(
        this.executor,
        threadId,
        cursor,
        newRows,
      );
      await touchThreadDetail(this.executor.db(), [threadId]);
      await writeMessageLinks(this.executor, threadId, rows);
      if (
        pending.some(
          (event) =>
            event.data.type === "message" || event.data.type === "user_message",
        )
      ) {
        await refreshLastMessageAt(this.executor, threadId);
      }
      /* oxlint-disable no-await-in-loop -- Writes share the caller's executor and follow event order. */
      for (const event of pending) {
        if (event.data.type === "turn_started") {
          await this.recordTurnInputParticipants(
            threadId,
            event.data.inputMessageIds,
            event.data.turnId,
          );
        }
      }
      /* oxlint-enable no-await-in-loop */
      const status =
        options.status ??
        pending
          .map((event) => eventStatus(event.data))
          .filter((write) => write !== undefined)
          .at(-1);
      if (status) {
        await setThreadStatus(this.executor.db(), [threadId], status);
      }
      return rows.map((row) => ({
        seq: row.seq,
        historyVersion: row.historyVersion,
      }));
    });
  }

  private async recordTurnInputParticipants(
    threadId: string,
    inputMessageIds: readonly string[],
    turnId: string,
  ): Promise<void> {
    const rows = await recordTurnInputs(
      this.executor.db(),
      { conversationId: threadId, turnId },
      inputMessageIds,
    );
    const rootArchived = await rootThreadIsArchived(this.executor, threadId);
    let restores = false;
    /* oxlint-disable no-await-in-loop -- Writes share the caller's executor and follow event order. */
    for (const row of rows) {
      const { data } = eventFromRow(row);
      if (!row.actorIdentityId || data.type !== "message") continue;
      if (data.meta?.["eventType"]) continue;
      const unarchives = eventUnarchivesThread(data);
      const isParticipant = await recordThreadParticipant(this.executor, {
        actorIdentityId: row.actorIdentityId,
        conversationId: threadId,
        atMs: row.createdAt.getTime(),
        message: true,
        rejoin: eventAddressesJunior(data) || (rootArchived && unarchives),
      });
      restores ||= isParticipant && unarchives;
    }
    /* oxlint-enable no-await-in-loop */
    if (restores) {
      await restoreArchivedPath(this.executor.db(), threadId);
    }
  }

  async replaceHistory(
    threadId: string,
    replacement: CompactionReplacement,
    options: { expectedHistoryVersion?: number } = {},
  ): Promise<HistoryReplacementResult> {
    const parsed = compactionReplacementSchema.parse(replacement);
    return withThreadEventLock(this.executor, threadId, async () => {
      const cursor = await readEventCursor(this.executor, threadId);
      const currentHistoryVersion = cursor.historyVersion;
      if (
        options.expectedHistoryVersion !== undefined &&
        options.expectedHistoryVersion !== currentHistoryVersion
      ) {
        return {
          status: "conflict" as const,
          historyVersion: currentHistoryVersion,
        };
      }
      await ensureThreadRow(this.executor, threadId, Date.now());
      const row = await insertHistoryReplacementRow(
        this.executor,
        threadId,
        cursor,
        rowFromEvent(parsed),
      );
      await touchThreadDetail(this.executor.db(), [threadId]);
      return {
        status: "replaced" as const,
        historyVersion: row.historyVersion,
        seq: row.seq,
      };
    });
  }

  async loadCurrentHistoryVersion(threadId: string): Promise<number> {
    return (await readEventCursor(this.executor, threadId)).historyVersion;
  }

  async loadCurrentHistory(threadId: string): Promise<ThreadEvent[]> {
    const db = this.executor.db();
    const currentHistoryVersion = db
      .select({
        historyVersion: sql<number>`max(${juniorThreadEvents.historyVersion})`,
      })
      .from(juniorThreadEvents)
      .where(eq(juniorThreadEvents.threadId, threadId));
    const rows = await db
      .select()
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          eq(juniorThreadEvents.historyVersion, currentHistoryVersion),
        ),
      )
      .orderBy(asc(juniorThreadEvents.seq));
    return (
      await withHistoryBaseRows(this.executor, rows, MODEL_HOST_EVENT_TYPES)
    ).map(eventFromRow);
  }

  async loadByIdempotencyKey(
    threadId: string,
    idempotencyKey: string,
  ): Promise<ThreadEvent | undefined> {
    const [row] = await this.executor
      .db()
      .select()
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          eq(juniorThreadEvents.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    return row ? eventFromRow(row) : undefined;
  }

  async loadEventsAfter(
    threadId: string,
    afterSeq: number,
  ): Promise<ThreadEvent[]> {
    const rows = await this.executor
      .db()
      .select()
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          gt(juniorThreadEvents.seq, afterSeq),
        ),
      )
      .orderBy(asc(juniorThreadEvents.seq));
    return rows.map(eventFromRow);
  }

  async loadHistoryContaining(
    threadId: string,
    seq: number,
    throughSeq?: number,
  ): Promise<ThreadEvent[] | undefined> {
    const db = this.executor.db();
    const boundaryHistoryVersion = db
      .select({ historyVersion: juniorThreadEvents.historyVersion })
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          eq(juniorThreadEvents.seq, seq),
        ),
      );
    const rows = await db
      .select()
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          eq(juniorThreadEvents.historyVersion, boundaryHistoryVersion),
          throughSeq === undefined
            ? undefined
            : lte(juniorThreadEvents.seq, Math.max(seq, throughSeq)),
        ),
      )
      .orderBy(asc(juniorThreadEvents.seq));
    if (rows.length === 0) return undefined;
    return (
      await withHistoryBaseRows(
        this.executor,
        rows.filter((row) => throughSeq === undefined || row.seq <= throughSeq),
        MODEL_HOST_EVENT_TYPES,
      )
    ).map(eventFromRow);
  }

  async loadLatestStructuredEvent(
    threadId: string,
    namespace: string,
    name: string,
  ): Promise<ThreadEvent | undefined> {
    const [row] = await this.executor
      .db()
      .select()
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          eq(juniorThreadEvents.type, "structured_event"),
          sql`${juniorThreadEvents.payload}->>'namespace' = ${namespace}`,
          sql`${juniorThreadEvents.payload}->>'name' = ${name}`,
        ),
      )
      .orderBy(desc(juniorThreadEvents.seq))
      .limit(1);
    return row ? eventFromRow(row) : undefined;
  }

  async loadLatestInstruction(
    threadId: string,
  ): Promise<ThreadEvent | undefined> {
    const [row] = await this.executor
      .db()
      .select()
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          eq(juniorThreadEvents.type, "user_message"),
          sql`${juniorThreadEvents.payload}->'provenance'->>'authority' = 'instruction'`,
        ),
      )
      .orderBy(desc(juniorThreadEvents.seq))
      .limit(1);
    return row ? eventFromRow(row) : undefined;
  }

  async loadMessageHistory(threadId: string): Promise<MessageHistory> {
    const [compactionRow] = await this.executor
      .db()
      .select()
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          eq(juniorThreadEvents.type, "messages_summarized"),
        ),
      )
      .orderBy(desc(juniorThreadEvents.seq))
      .limit(1);
    const historyFromSeq = compactionRow
      ? messagesSummarizedEventFromRow(compactionRow).data.historyFromSeq
      : 0;
    const rows = await this.executor
      .db()
      .select()
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          inArray(juniorThreadEvents.type, messageHistoryEventTypes),
          gte(juniorThreadEvents.seq, historyFromSeq),
        ),
      )
      .orderBy(asc(juniorThreadEvents.seq));
    return { events: rows.map(eventFromRow), historyFromSeq };
  }

  async loadHistory(threadId: string): Promise<ThreadEvent[]> {
    const rows = await this.executor
      .db()
      .select()
      .from(juniorThreadEvents)
      .where(eq(juniorThreadEvents.threadId, threadId))
      .orderBy(asc(juniorThreadEvents.seq));
    return rows.map(eventFromRow);
  }

  async loadEventsOfType(
    threadId: string,
    type: KnownThreadEventType,
  ): Promise<ThreadEvent[]> {
    const rows = await this.executor
      .db()
      .select()
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          eq(juniorThreadEvents.type, type),
        ),
      )
      .orderBy(asc(juniorThreadEvents.seq));
    return rows.map(eventFromRow);
  }

  async loadLatestEventOfTypes(
    threadId: string,
    types: readonly KnownThreadEventType[],
  ): Promise<ThreadEvent | undefined> {
    const [row] = await this.executor
      .db()
      .select()
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          inArray(juniorThreadEvents.type, [...types]),
        ),
      )
      .orderBy(desc(juniorThreadEvents.seq))
      .limit(1);
    return row ? eventFromRow(row) : undefined;
  }

  async loadCurrentEventsOfTypes(
    threadId: string,
    types: readonly KnownThreadEventType[],
  ): Promise<ThreadEvent[]> {
    const db = this.executor.db();
    const currentHistoryVersion = db
      .select({
        historyVersion: sql<number>`max(${juniorThreadEvents.historyVersion})`,
      })
      .from(juniorThreadEvents)
      .where(eq(juniorThreadEvents.threadId, threadId));
    const rows = await db
      .select()
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          eq(juniorThreadEvents.historyVersion, currentHistoryVersion),
          inArray(juniorThreadEvents.type, [...types]),
        ),
      )
      .orderBy(asc(juniorThreadEvents.seq));
    return rows.map(eventFromRow);
  }

  async query(
    threadId: string,
    query: ThreadEventQuery,
  ): Promise<ThreadEventPage> {
    if (query.limit < 1) {
      throw new Error("Thread event query limit must be at least 1");
    }
    if (
      query.afterSeq !== undefined &&
      query.beforeSeq !== undefined &&
      query.afterSeq >= query.beforeSeq
    ) {
      return { events: [], hasOlder: false, hasNewer: false };
    }

    const typeFilter =
      query.types && query.types.length > 0
        ? inArray(juniorThreadEvents.type, [...query.types])
        : undefined;
    const bounds = and(
      eq(juniorThreadEvents.threadId, threadId),
      query.afterSeq === undefined
        ? undefined
        : gt(juniorThreadEvents.seq, query.afterSeq),
      query.beforeSeq === undefined
        ? undefined
        : lt(juniorThreadEvents.seq, query.beforeSeq),
      typeFilter,
    );

    const newestFirst = query.afterSeq === undefined;
    const rows = await this.executor
      .db()
      .select()
      .from(juniorThreadEvents)
      .where(bounds)
      .orderBy(
        newestFirst
          ? desc(juniorThreadEvents.seq)
          : asc(juniorThreadEvents.seq),
      )
      .limit(query.limit + 1);

    const overflow = rows.length > query.limit;
    const pageRows = overflow ? rows.slice(0, query.limit) : rows;
    const events = (newestFirst ? [...pageRows].reverse() : pageRows).map(
      eventFromRow,
    );

    if (events.length === 0) {
      return { events, hasOlder: false, hasNewer: false };
    }

    const firstSeq = events[0]!.seq;
    const lastSeq = events[events.length - 1]!.seq;
    const hasOlder =
      newestFirst && overflow
        ? true
        : await this.hasMatchingEvent({
            conversationId: threadId,
            beforeSeq: firstSeq,
            typeFilter,
          });
    const hasNewer =
      !newestFirst && overflow
        ? true
        : await this.hasMatchingEvent({
            conversationId: threadId,
            afterSeq: lastSeq,
            typeFilter,
          });

    return { events, hasOlder, hasNewer };
  }

  private async hasMatchingEvent(args: {
    afterSeq?: number;
    beforeSeq?: number;
    conversationId: string;
    typeFilter: ReturnType<typeof inArray> | undefined;
  }): Promise<boolean> {
    if (
      args.afterSeq !== undefined &&
      args.beforeSeq !== undefined &&
      args.afterSeq >= args.beforeSeq
    ) {
      return false;
    }
    const [row] = await this.executor
      .db()
      .select({ seq: juniorThreadEvents.seq })
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, args.conversationId),
          args.afterSeq === undefined
            ? undefined
            : gt(juniorThreadEvents.seq, args.afterSeq),
          args.beforeSeq === undefined
            ? undefined
            : lt(juniorThreadEvents.seq, args.beforeSeq),
          args.typeFilter,
        ),
      )
      .limit(1);
    return row !== undefined;
  }
}

export function createSqlThreadEventStore(
  executor: JuniorSqlDatabase,
  state: StateAdapter,
): ThreadEventStore {
  return new SqlThreadEventStore(executor, state);
}

/** Record each accepted human input, including Messages that join mid-Turn. */
export async function recordTurnInputs(
  db: JuniorDatabase,
  { conversationId, turnId }: { conversationId: string; turnId: string },
  inputMessageIds: readonly string[],
) {
  if (!inputMessageIds.length) return [];
  const rows = await db
    .select({
      row: juniorThreadEvents,
      kind: juniorThreads.kind,
      author: juniorIdentities.kind,
    })
    .from(juniorThreadEvents)
    .innerJoin(
      juniorThreads,
      eq(juniorThreads.threadId, juniorThreadEvents.threadId),
    )
    .leftJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorThreadEvents.actorIdentityId),
    )
    .where(
      and(
        eq(juniorThreadEvents.threadId, conversationId),
        eq(juniorThreadEvents.type, "message"),
        inArray(sql<string>`${juniorThreadEvents.payload}->>'messageId'`, [
          ...inputMessageIds,
        ]),
      ),
    );

  const inputs = rows.flatMap(({ row, kind, author }) => {
    if (!isLead(kind) || author !== "user") return [];
    const { data } = eventFromRow(row);
    return data.type === "message" &&
      data.role === "user" &&
      !data.meta?.["eventType"] &&
      !data.meta?.["reviewItemChanges"]
      ? [{ leadId: conversationId, messageSeq: row.seq, openedByTurn: turnId }]
      : [];
  });
  if (inputs.length) {
    await db.insert(juniorLeadRequests).values(inputs).onConflictDoNothing();
  }
  return rows.map(({ row }) => row);
}
