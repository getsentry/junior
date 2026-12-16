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

const BASE_TYPES = [
  ...AGENT_HISTORY_ITEM_TYPES,
  ...HISTORY_REPLACEMENT_TYPES,
  HISTORY_BASE_TYPE,
];

export class HistoryBaseMissingError extends Error {
  constructor(base: HistoryBase) {
    super(
      `Inherited history of ${base.sourceConversationId} through seq ${base.throughSeq} is no longer stored`,
    );
    this.name = "HistoryBaseMissingError";
  }
}

export function historyBaseFromRow(row: EventRow): HistoryBase {
  const { type: _, ...base } = historyBaseDataSchema.parse({
    ...row.payload,
    type: row.type,
  });
  return base;
}

export async function appendHistoryBase(
  executor: JuniorSqlDatabase,
  threadId: string,
  base: HistoryBase,
  createdAtMs: number,
): Promise<void> {
  const event = { idempotencyKey: "history-base", createdAtMs };
  const [pending] = await unseenEvents(executor, threadId, [event]);
  if (!pending) return;
  const cursor = await readEventCursor(executor, threadId);
  await insertEventRows(
    executor,
    threadId,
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
      threadId: baseRow.threadId,
      historyVersion: baseRow.historyVersion,
      turnId: null,
    }),
  );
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
        eq(e.threadId, base.sourceConversationId),
        eq(e.historyVersion, base.historyVersion),
        lte(e.seq, base.throughSeq),
        inArray(e.type, [...types]),
      ),
    )
    .orderBy(asc(e.seq));
}

async function loadBaseRows(
  executor: JuniorSqlDatabase,
  base: HistoryBase,
  hostTypes: readonly string[],
): Promise<EventRow[]> {
  const rows = await selectSourceRows(executor, base, [
    ...BASE_TYPES,
    ...hostTypes,
  ]);
  if (
    rows.filter((row) => BASE_TYPES.includes(row.type)).at(-1)?.seq !==
    base.throughSeq
  ) {
    throw new HistoryBaseMissingError(base);
  }
  return (await withHistoryBaseRows(executor, rows, hostTypes)).filter(
    (row) => row.type !== HISTORY_BASE_TYPE,
  );
}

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

export async function historyBaseSession(
  executor: JuniorSqlDatabase,
  base: HistoryBase,
): Promise<string> {
  const e = juniorThreadEvents;
  const [sourceBase] = await executor
    .db()
    .select()
    .from(e)
    .where(
      and(
        eq(e.threadId, base.sourceConversationId),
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

export async function loadModelSession(
  executor: JuniorSqlDatabase,
  threadId: string,
): Promise<string> {
  const e = juniorThreadEvents;
  const [baseRow] = await executor
    .db()
    .select()
    .from(e)
    .where(and(eq(e.threadId, threadId), eq(e.type, HISTORY_BASE_TYPE)))
    .limit(1);
  if (!baseRow) return threadId;
  const { historyVersion } = await readEventCursor(executor, threadId);
  return baseRow.historyVersion === historyVersion
    ? await historyBaseSession(executor, historyBaseFromRow(baseRow))
    : threadId;
}

export async function loadForkSourceId(
  executor: JuniorSqlDatabase,
  threadId: string,
): Promise<string | undefined> {
  const e = juniorThreadEvents;
  const [baseRow] = await executor
    .db()
    .select()
    .from(e)
    .where(and(eq(e.threadId, threadId), eq(e.type, HISTORY_BASE_TYPE)))
    .orderBy(asc(e.seq))
    .limit(1);
  return baseRow
    ? await historyBaseSession(executor, historyBaseFromRow(baseRow))
    : undefined;
}

export async function loadHistoryBaseRow(
  executor: JuniorSqlDatabase,
  threadId: string,
  seq: number,
): Promise<EventRow | undefined> {
  const e = juniorThreadEvents;
  const [baseRow] = await executor
    .db()
    .select()
    .from(e)
    .where(and(eq(e.threadId, threadId), eq(e.type, HISTORY_BASE_TYPE)))
    .limit(1);
  const base = baseRow ? historyBaseFromRow(baseRow) : undefined;
  if (!base || base.throughSeq < seq) return undefined;
  const [row] = await executor
    .db()
    .select()
    .from(e)
    .where(
      and(
        eq(e.threadId, base.sourceConversationId),
        eq(e.seq, seq),
        inArray(e.type, BASE_TYPES),
      ),
    )
    .limit(1);
  const found =
    row && row.type !== HISTORY_BASE_TYPE
      ? row
      : await loadHistoryBaseRow(executor, base.sourceConversationId, seq);
  return found && { ...found, threadId: threadId, turnId: null };
}
