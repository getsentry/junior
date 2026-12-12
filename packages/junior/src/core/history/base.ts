// A History base stands for a fork's inherited agent history: the source rows
// of one History version through one seq, read in place of the base row and
// never copied. The base row's seq is above them, so merged rows keep seq
// order. Only model-history reads add them, and a History replacement starts
// a version without the base.
import { and, asc, eq, inArray, lte } from "drizzle-orm";
import {
  AGENT_HISTORY_ITEM_TYPES,
  agentHistoryItemSchema,
  HISTORY_BASE_TYPE,
  HISTORY_REPLACEMENT_TYPES,
  historyBaseDataSchema,
  type HistoryBase,
} from "./items";
import { encodeAgentHistoryPayload } from "./rows";
import {
  insertEventRows,
  readEventCursor,
  unseenEvents,
} from "@/thread-events/store";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorThreadEvents } from "@/db/schema/thread-events";

type EventRow = typeof juniorThreadEvents.$inferSelect;

/** The event types that a History base stands for, and the base itself. */
const BASE_TYPES = [
  ...AGENT_HISTORY_ITEM_TYPES,
  ...HISTORY_REPLACEMENT_TYPES,
  HISTORY_BASE_TYPE,
];

/** The source history of a History base is no longer stored. */
export class HistoryBaseMissingError extends Error {
  constructor(base: HistoryBase) {
    super(
      `Inherited history of ${base.sourceConversationId} through seq ${base.throughSeq} is no longer stored`,
    );
    this.name = "HistoryBaseMissingError";
  }
}

/** The History base that a `history_base` row stores. */
export function historyBaseFromRow(row: EventRow): HistoryBase {
  const { type: _, ...base } = historyBaseDataSchema.parse({
    ...row.payload,
    type: row.type,
  });
  return base;
}

/**
 * Store the History base of a fork as its next event, above `throughSeq` and
 * at its current History version. A fork stores one base, so a retry stores
 * nothing. Call it under `withThreadEventLock`, before the fork's
 * other events, so none of them shares a seq with the inherited history.
 */
export async function appendHistoryBase(
  executor: JuniorSqlDatabase,
  conversationId: string,
  base: HistoryBase,
  createdAtMs: number,
): Promise<void> {
  const event = { idempotencyKey: "history-base", createdAtMs };
  const [pending] = await unseenEvents(executor, conversationId, [event]);
  if (!pending) return;
  const cursor = await readEventCursor(executor, conversationId);
  await insertEventRows(
    executor,
    conversationId,
    {
      nextSeq: Math.max(cursor.nextSeq, base.throughSeq + 1),
      historyVersion: cursor.historyVersion,
    },
    [
      {
        ...event,
        type: HISTORY_BASE_TYPE,
        schemaVersion: 1,
        payload: { ...base },
      },
    ],
  );
}

/**
 * Add the source rows of the History base in `rows` of one History version,
 * with the source rows of `hostTypes` that the host's model history reads.
 * They take the base row's version and Conversation and no Turn. Throws
 * `HistoryBaseMissingError` when the source rows are gone, such as after a
 * purge of the source, so a fork never runs with part of its context.
 */
export async function withHistoryBaseRows(
  executor: JuniorSqlDatabase,
  rows: EventRow[],
  hostTypes: readonly string[] = [],
): Promise<EventRow[]> {
  const baseRow = rows.find((row) => row.type === HISTORY_BASE_TYPE);
  if (!baseRow) return rows;
  const base = historyBaseFromRow(baseRow);
  const inherited = (await loadBaseRows(executor, base, hostTypes)).map(
    (source): EventRow => ({
      ...source,
      conversationId: baseRow.conversationId,
      historyVersion: baseRow.historyVersion,
      turnId: null,
    }),
  );
  // They take the base row's seq, which readers skip, so they come right
  // after the inherited history and before the fork's own rows.
  const toolResults = (base.toolResults ?? []).map((result): EventRow => ({
    ...baseRow,
    idempotencyKey: null,
    type: "tool_result",
    ...encodeAgentHistoryPayload(
      agentHistoryItemSchema.parse({
        type: "tool_result",
        toolCallId: result.toolCallId,
        toolName: result.toolName,
        content: [{ type: "text", text: result.text }],
        isError: false,
        timestamp: baseRow.createdAt.getTime(),
      }),
    ),
  }));
  return [...rows, ...inherited, ...toolResults].sort((a, b) => a.seq - b.seq);
}

/** The source rows of `types` that one base stands for, oldest first. */
async function selectSourceRows(
  executor: JuniorSqlDatabase,
  base: HistoryBase,
  types: readonly string[],
): Promise<EventRow[]> {
  const e = juniorThreadEvents;
  return await executor
    .db()
    .select()
    .from(e)
    .where(
      and(
        eq(e.conversationId, base.sourceConversationId),
        eq(e.historyVersion, base.historyVersion),
        lte(e.seq, base.throughSeq),
        inArray(e.type, [...types]),
      ),
    )
    .orderBy(asc(e.seq));
}

/** The source rows of one base, with the base of the source expanded. */
async function loadBaseRows(
  executor: JuniorSqlDatabase,
  base: HistoryBase,
  hostTypes: readonly string[],
): Promise<EventRow[]> {
  const rows = await selectSourceRows(executor, base, [
    ...BASE_TYPES,
    ...hostTypes,
  ]);
  // The base ends at an agent history row or a base row, so a missing last
  // one means the source rows were deleted.
  if (
    rows.filter((row) => BASE_TYPES.includes(row.type)).at(-1)?.seq !==
    base.throughSeq
  ) {
    throw new HistoryBaseMissingError(base);
  }
  // The fork keeps only its own base row.
  return (await withHistoryBaseRows(executor, rows, hostTypes)).filter(
    (row) => row.type !== HISTORY_BASE_TYPE,
  );
}

/**
 * Load the source rows of `types` that a History base stands for, oldest
 * first, with the rows that the base of the source stands for. Plugin prompt
 * history reads inherited Turn contexts this way.
 */
export async function loadHistoryBaseRowsOfTypes(
  executor: JuniorSqlDatabase,
  base: HistoryBase,
  types: readonly string[],
): Promise<EventRow[]> {
  const rows = await selectSourceRows(executor, base, [
    ...types,
    HISTORY_BASE_TYPE,
  ]);
  const nested = rows.find((row) => row.type === HISTORY_BASE_TYPE);
  const own = rows.filter((row) => row.type !== HISTORY_BASE_TYPE);
  // The base row's seq is above every row that it stands for.
  return nested
    ? [
        ...(await loadHistoryBaseRowsOfTypes(
          executor,
          historyBaseFromRow(nested),
          types,
        )),
        ...own,
      ]
    : own;
}

/**
 * The model session of a fork with `base`: the session of its source at the
 * base. The inherited history is the cached prompt prefix of that session,
 * so the fork's model requests go to the same AI Gateway session.
 */
export async function historyBaseSession(
  executor: JuniorSqlDatabase,
  base: HistoryBase,
): Promise<string> {
  const e = juniorThreadEvents;
  // The source reads its own base at the fork point when that History
  // version holds it.
  const [sourceBase] = await executor
    .db()
    .select()
    .from(e)
    .where(
      and(
        eq(e.conversationId, base.sourceConversationId),
        eq(e.type, HISTORY_BASE_TYPE),
        eq(e.historyVersion, base.historyVersion),
        lte(e.seq, base.throughSeq),
      ),
    )
    .limit(1);
  return sourceBase
    ? await historyBaseSession(executor, historyBaseFromRow(sourceBase))
    : base.sourceConversationId;
}

/**
 * The model session of a Conversation: its History base's session while
 * its current History version reads the base, else its own id. After a
 * History replacement of its own, the fork's prompt is its own.
 */
export async function loadModelSession(
  executor: JuniorSqlDatabase,
  conversationId: string,
): Promise<string> {
  const e = juniorThreadEvents;
  const [baseRow] = await executor
    .db()
    .select()
    .from(e)
    .where(
      and(eq(e.conversationId, conversationId), eq(e.type, HISTORY_BASE_TYPE)),
    )
    .limit(1);
  if (!baseRow) return conversationId;
  const { historyVersion } = await readEventCursor(executor, conversationId);
  return baseRow.historyVersion === historyVersion
    ? await historyBaseSession(executor, historyBaseFromRow(baseRow))
    : conversationId;
}

/**
 * The Conversation that a fork was forked from, through any fork of a fork,
 * or undefined for a Conversation with no History base. Unlike
 * `loadModelSession`, it reads the base of every History version, so a fork
 * keeps its source after compaction.
 */
export async function loadForkSourceId(
  executor: JuniorSqlDatabase,
  conversationId: string,
): Promise<string | undefined> {
  const e = juniorThreadEvents;
  const [baseRow] = await executor
    .db()
    .select()
    .from(e)
    .where(
      and(eq(e.conversationId, conversationId), eq(e.type, HISTORY_BASE_TYPE)),
    )
    .orderBy(asc(e.seq))
    .limit(1);
  return baseRow
    ? await historyBaseSession(executor, historyBaseFromRow(baseRow))
    : undefined;
}

/**
 * Find the source row that a Conversation's History base stands for at
 * `seq`, of any History version of the source through the base. The model
 * of a fork reads these rows as its own, such as a cleared tool result that
 * names its seq. Undefined when no base covers the seq.
 */
export async function loadHistoryBaseRow(
  executor: JuniorSqlDatabase,
  conversationId: string,
  seq: number,
): Promise<EventRow | undefined> {
  const e = juniorThreadEvents;
  const [baseRow] = await executor
    .db()
    .select()
    .from(e)
    .where(
      and(eq(e.conversationId, conversationId), eq(e.type, HISTORY_BASE_TYPE)),
    )
    .limit(1);
  const base = baseRow ? historyBaseFromRow(baseRow) : undefined;
  if (!base || base.throughSeq < seq) return undefined;
  const [row] = await executor
    .db()
    .select()
    .from(e)
    .where(
      and(
        eq(e.conversationId, base.sourceConversationId),
        eq(e.seq, seq),
        inArray(e.type, BASE_TYPES),
      ),
    )
    .limit(1);
  // Below its own base, the source stores no agent history.
  const found =
    row && row.type !== HISTORY_BASE_TYPE
      ? row
      : await loadHistoryBaseRow(executor, base.sourceConversationId, seq);
  return found && { ...found, conversationId, turnId: null };
}
