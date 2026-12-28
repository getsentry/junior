import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  or,
  sql,
} from "drizzle-orm";
import * as z from "zod";
import {
  juniorMemoryEmbeddings,
  juniorMemoryMemories,
} from "@/db/schema/memory";
import { publicMemoryScope } from "./scope";
import { parseMemoryRow, type MemoryDb, type MemoryRecord } from "./store";
import type { MemorySourcePlatform } from "@/db/memory";
import { MEMORY_KINDS } from "@/db/memory";

const DAY_MS = 24 * 60 * 60 * 1_000;
const nonEmptyStringSchema = z.string().min(1);
const cursorSchema = z
  .object({
    archived: z.literal(true).optional(),
    createdAtMs: z.number().finite(),
    id: nonEmptyStringSchema,
    kind: z.enum(MEMORY_KINDS).optional(),
    origin: z.enum(["automatic", "explicit"]).optional(),
    query: z.string().max(200).optional(),
    version: z.literal(1),
  })
  .strict();
const pageInputSchema = z
  .object({
    archived: z.boolean().optional(),
    cursor: z.string().min(1).max(1_000).optional(),
    kind: z.enum(MEMORY_KINDS).optional(),
    limit: z.number().int().min(1).max(50),
    origin: z.enum(["automatic", "explicit"]).optional(),
    query: z.string().max(200).optional(),
  })
  .strict();
const timelineDaysSchema = z.number().int().min(1).max(365);

export type MemoryView = MemoryRecord & {
  origin: "automatic" | "explicit" | "other";
  sourcePlatform: MemorySourcePlatform;
};

interface MemoryPage {
  memories: MemoryView[];
  nextCursor?: string;
}

type MemoryPageInput = z.output<typeof pageInputSchema>;

export class InvalidMemoryCursorError extends Error {
  constructor() {
    super("Memory cursor is invalid.");
    this.name = "InvalidMemoryCursorError";
  }
}

export class MemoryNotFoundError extends Error {
  constructor() {
    super("Memory was not found for this user.");
    this.name = "MemoryNotFoundError";
  }
}

function publicScopePredicate() {
  return and(
    eq(juniorMemoryMemories.scope, publicMemoryScope.scope),
    eq(juniorMemoryMemories.scopeKey, publicMemoryScope.scopeKey),
  );
}

function activeMemoryPredicate(nowMs: number) {
  return and(
    publicScopePredicate(),
    isNull(juniorMemoryMemories.archivedAtMs),
    isNull(juniorMemoryMemories.supersededAtMs),
    isNull(juniorMemoryMemories.supersededById),
    or(
      isNull(juniorMemoryMemories.expiresAtMs),
      gt(juniorMemoryMemories.expiresAtMs, nowMs),
    ),
  );
}

export function archivedMemoryPredicate(nowMs: number) {
  return and(
    publicScopePredicate(),
    isNotNull(juniorMemoryMemories.archivedAtMs),
    isNull(juniorMemoryMemories.supersededAtMs),
    or(
      isNull(juniorMemoryMemories.expiresAtMs),
      gt(juniorMemoryMemories.expiresAtMs, nowMs),
    ),
  );
}

function utcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function searchTerms(query: string): string[] {
  return [
    ...new Set(
      query
        .toLowerCase()
        .split(/[^a-z0-9_'-]+/)
        .map((term) => term.trim())
        .filter((term) => term.length >= 2),
    ),
  ];
}

function searchPredicate(query: string | undefined) {
  if (query === undefined) return undefined;
  const terms = searchTerms(query);
  if (terms.length === 0) return sql`false`;
  return or(
    ...terms.map((term) => ilike(juniorMemoryMemories.content, `%${term}%`)),
  );
}

function memoryOrigin(idempotencyKey: string | null): MemoryView["origin"] {
  if (idempotencyKey?.startsWith("session:")) return "automatic";
  if (idempotencyKey?.startsWith("tool:")) return "explicit";
  return "other";
}

function toMemoryView(
  row: typeof juniorMemoryMemories.$inferSelect,
): MemoryView {
  return {
    ...parseMemoryRow(row),
    origin: memoryOrigin(row.idempotencyKey),
    sourcePlatform: row.sourcePlatform,
  };
}

function cursorFilters(input: MemoryPageInput) {
  return {
    archived: input.archived || undefined,
    kind: input.kind,
    origin: input.origin,
    query: input.query?.trim() || undefined,
  };
}

function decodeCursor(
  value: string | undefined,
  filters: ReturnType<typeof cursorFilters>,
) {
  if (!value) return undefined;
  try {
    const parsed = cursorSchema.parse(
      JSON.parse(Buffer.from(value, "base64url").toString("utf8")),
    );
    if (
      parsed.archived !== filters.archived ||
      parsed.query !== filters.query ||
      parsed.kind !== filters.kind ||
      parsed.origin !== filters.origin
    ) {
      throw new InvalidMemoryCursorError();
    }
    return { createdAtMs: parsed.createdAtMs, id: parsed.id };
  } catch {
    throw new InvalidMemoryCursorError();
  }
}

function encodeCursor(
  createdBefore: { createdAtMs: number; id: string },
  filters: ReturnType<typeof cursorFilters>,
): string {
  return Buffer.from(
    JSON.stringify({ ...createdBefore, ...filters, version: 1 }),
    "utf8",
  ).toString("base64url");
}

export async function archiveMemory(db: MemoryDb, id: string) {
  const memoryId = nonEmptyStringSchema.parse(id);
  const nowMs = Date.now();
  const updated = await db
    .update(juniorMemoryMemories)
    .set({
      archivedAtMs: nowMs,
      archiveReason: "user_removed",
    })
    .where(
      and(activeMemoryPredicate(nowMs), eq(juniorMemoryMemories.id, memoryId)),
    )
    .returning();
  if (!updated[0]) throw new MemoryNotFoundError();
  await db
    .delete(juniorMemoryEmbeddings)
    .where(eq(juniorMemoryEmbeddings.memoryId, memoryId));
  return parseMemoryRow(updated[0]);
}

export async function getMemory(
  db: MemoryDb,
  id: string,
  options: { archived?: boolean } = {},
): Promise<MemoryView> {
  const memoryId = nonEmptyStringSchema.parse(id);
  const nowMs = Date.now();
  const state = options.archived
    ? archivedMemoryPredicate(nowMs)
    : activeMemoryPredicate(nowMs);
  const rows = await db
    .select()
    .from(juniorMemoryMemories)
    .where(and(state, eq(juniorMemoryMemories.id, memoryId)))
    .limit(1);
  if (!rows[0]) throw new MemoryNotFoundError();
  return toMemoryView(rows[0]);
}

export async function getMemories(
  db: MemoryDb,
  ids: readonly string[],
): Promise<MemoryView[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select()
    .from(juniorMemoryMemories)
    .where(
      and(
        activeMemoryPredicate(Date.now()),
        inArray(juniorMemoryMemories.id, [...ids]),
      ),
    );
  return rows.map(toMemoryView);
}

export async function listMemories(
  db: MemoryDb,
  input: MemoryPageInput,
): Promise<MemoryPage> {
  input = pageInputSchema.parse(input);
  const filters = cursorFilters(input);
  const cursor = decodeCursor(input.cursor, filters);
  const state = input.archived
    ? archivedMemoryPredicate(Date.now())
    : activeMemoryPredicate(Date.now());
  const createdBefore = cursor
    ? or(
        lt(juniorMemoryMemories.createdAtMs, cursor.createdAtMs),
        and(
          eq(juniorMemoryMemories.createdAtMs, cursor.createdAtMs),
          gt(juniorMemoryMemories.id, cursor.id),
        ),
      )
    : undefined;
  const search = searchPredicate(input.query);
  const kind = input.kind
    ? eq(juniorMemoryMemories.kind, input.kind)
    : undefined;
  const origin =
    input.origin === "automatic"
      ? like(juniorMemoryMemories.idempotencyKey, "session:%")
      : input.origin === "explicit"
        ? like(juniorMemoryMemories.idempotencyKey, "tool:%")
        : undefined;
  const rows = await db
    .select()
    .from(juniorMemoryMemories)
    .where(and(state, createdBefore, search, kind, origin))
    .orderBy(
      desc(juniorMemoryMemories.createdAtMs),
      asc(juniorMemoryMemories.id),
    )
    .limit(input.limit + 1);
  const memories = rows.slice(0, input.limit).map(toMemoryView);
  const last = memories.at(-1);
  if (rows.length <= input.limit || !last) return { memories };
  const next = { createdAtMs: last.createdAtMs, id: last.id };
  return { memories, nextCursor: encodeCursor(next, filters) };
}

export async function getMemoryStats(db: MemoryDb) {
  const nowMs = Date.now();
  const [counts] = await db
    .select({
      active: sql<number>`count(*)`.mapWith(Number),
      automatic:
        sql<number>`count(*) filter (where ${juniorMemoryMemories.idempotencyKey} like 'session:%')`.mapWith(
          Number,
        ),
      createdThirtyDays:
        sql<number>`count(*) filter (where ${juniorMemoryMemories.createdAtMs} >= ${nowMs - 30 * DAY_MS})`.mapWith(
          Number,
        ),
      embedded:
        sql<number>`count(*) filter (where exists (select 1 from ${juniorMemoryEmbeddings} where ${juniorMemoryEmbeddings.memoryId} = ${juniorMemoryMemories.id}))`.mapWith(
          Number,
        ),
      explicit:
        sql<number>`count(*) filter (where ${juniorMemoryMemories.idempotencyKey} like 'tool:%')`.mapWith(
          Number,
        ),
      knowledge:
        sql<number>`count(*) filter (where ${juniorMemoryMemories.kind} = 'knowledge')`.mapWith(
          Number,
        ),
      preference:
        sql<number>`count(*) filter (where ${juniorMemoryMemories.kind} = 'preference')`.mapWith(
          Number,
        ),
      procedure:
        sql<number>`count(*) filter (where ${juniorMemoryMemories.kind} = 'procedure')`.mapWith(
          Number,
        ),
    })
    .from(juniorMemoryMemories)
    .where(activeMemoryPredicate(nowMs));
  if (!counts) throw new Error("Memory stats query returned no row.");
  return counts;
}

export async function getMemoryTimeline(db: MemoryDb, days: number) {
  days = timelineDaysSchema.parse(days);
  const todayMs = Date.parse(`${utcDate(Date.now())}T00:00:00.000Z`);
  const startMs = todayMs - (days - 1) * DAY_MS;
  const rows = await db
    .select({
      date: sql<string>`to_char(to_timestamp(${juniorMemoryMemories.createdAtMs} / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`.as(
        "date",
      ),
      count: sql<number>`count(*)`.mapWith(Number),
    })
    .from(juniorMemoryMemories)
    .where(
      and(
        publicScopePredicate(),
        gt(juniorMemoryMemories.createdAtMs, startMs - 1),
      ),
    )
    .groupBy(
      sql`to_char(to_timestamp(${juniorMemoryMemories.createdAtMs} / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
    );
  const byDate = new Map(rows.map((row) => [row.date, row]));
  return Array.from({ length: days }, (_, index) => {
    const date = utcDate(startMs + index * DAY_MS);
    const row = byDate.get(date);
    return {
      date,
      count: row?.count ?? 0,
    };
  });
}

export async function getMemoryTimelineHours(db: MemoryDb, hours = 24) {
  const end = new Date();
  end.setUTCMinutes(0, 0, 0);
  const startMs = end.getTime() - (hours - 1) * 60 * 60 * 1_000;
  const rows = await db
    .select({
      date: sql<string>`to_char(to_timestamp(${juniorMemoryMemories.createdAtMs} / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24')`.as(
        "date",
      ),
      count: sql<number>`count(*)`.mapWith(Number),
    })
    .from(juniorMemoryMemories)
    .where(
      and(
        publicScopePredicate(),
        gt(juniorMemoryMemories.createdAtMs, startMs - 1),
      ),
    )
    .groupBy(
      sql`to_char(to_timestamp(${juniorMemoryMemories.createdAtMs} / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24')`,
    );
  const byHour = new Map(rows.map((row) => [row.date, row]));
  return Array.from({ length: hours }, (_, index) => {
    const date = new Date(startMs + index * 60 * 60 * 1_000)
      .toISOString()
      .slice(0, 13);
    const row = byHour.get(date);
    return {
      date,
      count: row?.count ?? 0,
    };
  });
}
