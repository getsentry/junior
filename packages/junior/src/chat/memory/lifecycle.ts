import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  type SQL,
} from "drizzle-orm";
import {
  juniorMemoryEmbeddings,
  juniorMemoryMemories,
  juniorMemorySignals,
} from "@/db/schema/memory";
import { publicMemoryScope, type ResolvedMemoryScope } from "./scope";
import type { MemoryDb } from "./store";

export const RETIRE_REASONS = ["contradicted", "superseded"] as const;
export type RetireReason = (typeof RETIRE_REASONS)[number];

type MemoryRow = typeof juniorMemoryMemories.$inferSelect;
type MemoryTx = Parameters<Parameters<MemoryDb["transaction"]>[0]>[0];

function activePublicPredicate(nowMs: number): SQL[] {
  return [
    eq(juniorMemoryMemories.scope, publicMemoryScope.scope),
    eq(juniorMemoryMemories.scopeKey, publicMemoryScope.scopeKey),
    isNull(juniorMemoryMemories.archivedAtMs),
    isNull(juniorMemoryMemories.supersededAtMs),
    isNull(juniorMemoryMemories.supersededById),
    or(
      isNull(juniorMemoryMemories.expiresAtMs),
      gt(juniorMemoryMemories.expiresAtMs, nowMs),
    )!,
  ];
}

export async function loadActiveMemoryRows(
  db: MemoryDb,
  ids: readonly string[],
  nowMs: number,
): Promise<MemoryRow[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select()
    .from(juniorMemoryMemories)
    .where(
      and(
        ...activePublicPredicate(nowMs),
        inArray(juniorMemoryMemories.id, [...ids]),
      ),
    );
  const rowsById = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = rowsById.get(id);
    return row ? [row] : [];
  });
}

export async function findArchivedWriteKeyMemory(
  db: MemoryDb,
  args: { idempotencyKey: string; scope: ResolvedMemoryScope },
): Promise<MemoryRow | undefined> {
  const [row] = await db
    .select()
    .from(juniorMemoryMemories)
    .where(
      and(
        eq(juniorMemoryMemories.scope, args.scope.scope),
        eq(juniorMemoryMemories.scopeKey, args.scope.scopeKey),
        eq(juniorMemoryMemories.idempotencyKey, args.idempotencyKey),
        isNotNull(juniorMemoryMemories.archivedAtMs),
        ne(juniorMemoryMemories.archiveReason, "expired"),
      ),
    )
    .limit(1);
  return row;
}

export async function retireMemoryRows(
  db: MemoryDb | MemoryTx,
  args: {
    auditKey: string;
    conversationId: string | undefined;
    filters?: SQL[];
    ids: readonly string[];
    nowMs: number;
    reason: RetireReason;
    supersededById?: string | undefined;
  },
): Promise<MemoryRow[]> {
  if (args.ids.length === 0) return [];
  return await db.transaction(async (tx) => {
    const retired = await tx
      .update(juniorMemoryMemories)
      .set({
        archivedAtMs: args.nowMs,
        archiveReason: args.reason,
        supersededById: args.supersededById ?? null,
      })
      .where(
        and(
          ...activePublicPredicate(args.nowMs),
          ...(args.filters ?? []),
          inArray(juniorMemoryMemories.id, [...args.ids]),
        ),
      )
      .returning();
    if (retired.length > 0) {
      await tx.delete(juniorMemoryEmbeddings).where(
        inArray(
          juniorMemoryEmbeddings.memoryId,
          retired.map((row) => row.id),
        ),
      );
      await tx
        .insert(juniorMemorySignals)
        .values(
          retired.map((row) => ({
            conversationId: args.conversationId ?? null,
            idempotencyKey: args.auditKey,
            memoryId: row.id,
            observedAtMs: args.nowMs,
            signal: args.reason,
          })),
        )
        .onConflictDoNothing();
    }
    return retired;
  });
}
