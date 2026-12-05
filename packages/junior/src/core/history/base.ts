// A History base stands for a fork's inherited agent history: the source rows
// of one History version through one seq, read in place of the base row and
// never copied. The base row's seq is above them, so merged rows keep seq
// order. Only model-history reads add them, and a History replacement starts
// a version without the base.
import { and, asc, eq, inArray, lte } from "drizzle-orm";
import {
  AGENT_HISTORY_ITEM_TYPES,
  HISTORY_BASE_TYPE,
  HISTORY_REPLACEMENT_TYPES,
  historyBaseDataSchema,
  type HistoryBase,
} from "./items";
import {
  insertEventRows,
  readEventCursor,
  unseenEvents,
} from "@/conversation-events/store";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorConversationEvents } from "@/db/schema/conversation-events";

type EventRow = typeof juniorConversationEvents.$inferSelect;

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

function baseFromRow(row: EventRow): HistoryBase {
  const { type: _, ...base } = historyBaseDataSchema.parse({
    ...row.payload,
    type: row.type,
  });
  return base;
}

/**
 * Store the History base of a fork as its next event, above `throughSeq` and
 * at its current History version. A fork stores one base, so a retry stores
 * nothing. Call it under `withConversationEventLock`, before the fork's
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
 * Add the source rows of the History base in `rows` of one History version.
 * They take the version and Conversation of the base row and no Turn. Throws
 * `HistoryBaseMissingError` when the source rows are gone, such as after a
 * purge of the source, so a fork never runs with part of its context.
 */
export async function withHistoryBaseRows(
  executor: JuniorSqlDatabase,
  rows: EventRow[],
): Promise<EventRow[]> {
  const baseRow = rows.find((row) => row.type === HISTORY_BASE_TYPE);
  if (!baseRow) return rows;
  const inherited = (await loadBaseRows(executor, baseFromRow(baseRow))).map(
    (source): EventRow => ({
      ...source,
      conversationId: baseRow.conversationId,
      historyVersion: baseRow.historyVersion,
      turnId: null,
    }),
  );
  return [...rows, ...inherited].sort((a, b) => a.seq - b.seq);
}

/** The source rows of `types` that one base stands for, oldest first. */
async function selectSourceRows(
  executor: JuniorSqlDatabase,
  base: HistoryBase,
  types: readonly string[],
): Promise<EventRow[]> {
  const e = juniorConversationEvents;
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
): Promise<EventRow[]> {
  const rows = await selectSourceRows(executor, base, BASE_TYPES);
  // The base ends at one of these rows, so a missing last row means the
  // source rows were deleted.
  if (rows.at(-1)?.seq !== base.throughSeq) {
    throw new HistoryBaseMissingError(base);
  }
  // The fork keeps only its own base row.
  return (await withHistoryBaseRows(executor, rows)).filter(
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
          baseFromRow(nested),
          types,
        )),
        ...own,
      ]
    : own;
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
  const e = juniorConversationEvents;
  const [baseRow] = await executor
    .db()
    .select()
    .from(e)
    .where(
      and(eq(e.conversationId, conversationId), eq(e.type, HISTORY_BASE_TYPE)),
    )
    .limit(1);
  const base = baseRow ? baseFromRow(baseRow) : undefined;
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
