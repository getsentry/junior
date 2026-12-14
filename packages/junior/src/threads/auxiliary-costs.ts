import type { AppContext } from "@/app/context-types";
import { and, inArray, sql, type SQL } from "drizzle-orm";
import * as z from "zod";
import {
  readSubtreeEventWatermarks,
  seqRangeJoin,
  type ThreadEventWatermark,
  type SeqRange,
} from "@/threads/sql/event-watermarks";
import { getStateValues, setStateValues } from "@/chat/state/adapter";
import {
  isEmptySubtreeScope,
  type ThreadSubtreeScope,
} from "@/threads/sql/subtree";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadEvents } from "@/db/schema";
import type { ThreadAuxiliaryCosts } from "./schema/thread";
import { legacyNotCopiedByFork } from "@/threads/fork";

const CORE_COST_EVENT_TYPES = [
  "compaction",
  "compaction_prepared",
  "guardian_action_reviewed",
  "turn_routed",
] as const;

function eventCost(): SQL<number | null> {
  return sql<number | null>`CASE
    WHEN ${juniorThreadEvents.type} = 'structured_event'
      AND jsonb_typeof(${juniorThreadEvents.payload}->'content'->'costUsd') = 'number'
      THEN (${juniorThreadEvents.payload}->'content'->>'costUsd')::numeric
    WHEN ${inArray(juniorThreadEvents.type, [...CORE_COST_EVENT_TYPES])}
      AND jsonb_typeof(${juniorThreadEvents.payload}->'costUsd') = 'number'
      THEN (${juniorThreadEvents.payload}->>'costUsd')::numeric
    ELSE NULL
  END`;
}

export interface ThreadTreeAuxiliaryCosts {
  total: ThreadAuxiliaryCosts;
  childAgentCostUsd?: number;
}

function addCostUsd(left: number, right: number): number {
  return Math.round((left + right) * 1e12) / 1e12;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

const operationSumsSchema = z.object({
  costUsd: z.number(),
  events: z.number().int(),
  name: z.string(),
  namespace: z.string(),
});
type OperationSums = z.infer<typeof operationSumsSchema>;

const auxiliaryCostCacheSchema = z.object({
  seq: z.number().int(),
  originMs: z.number(),
  operations: z.array(operationSumsSchema),
});
type AuxiliaryCostCache = z.infer<typeof auxiliaryCostCacheSchema>;
const AUXILIARY_COST_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function auxiliaryCostCacheKey(conversationId: string): string {
  return `conversation-auxiliary-costs:v2:${conversationId}`;
}

function operationKey(operation: OperationSums): string {
  return `${operation.namespace}\u0000${operation.name}`;
}

function mergeOperations(
  operations: Iterable<OperationSums>,
): Map<string, OperationSums> {
  const merged = new Map<string, OperationSums>();
  for (const operation of operations) {
    const key = operationKey(operation);
    const current = merged.get(key);
    merged.set(
      key,
      current
        ? {
            ...current,
            costUsd: addCostUsd(current.costUsd, operation.costUsd),
            events: current.events + operation.events,
          }
        : operation,
    );
  }
  return merged;
}

async function sumOperationCosts(
  db: JuniorDatabase,
  ranges: readonly SeqRange[],
): Promise<Array<OperationSums & { conversationId: string }>> {
  const namespace = sql<string>`CASE
    WHEN ${juniorThreadEvents.type} = 'structured_event'
      THEN ${juniorThreadEvents.payload}->>'namespace'
    ELSE 'junior'
  END`;
  const name = sql<string>`CASE
    WHEN ${juniorThreadEvents.type} = 'structured_event'
      THEN ${juniorThreadEvents.payload}->>'name'
    WHEN ${juniorThreadEvents.type} = 'compaction_prepared'
      THEN 'compaction'
    ELSE ${juniorThreadEvents.type}
  END`;
  const cost = eventCost();
  return await db
    .select({
      conversationId: juniorThreadEvents.conversationId,
      costUsd: sql<number>`round(sum(${cost}), 12)::double precision`.mapWith(
        Number,
      ),
      events: sql<number>`count(*)::integer`.mapWith(Number),
      name,
      namespace,
    })
    .from(juniorThreadEvents)
    .innerJoin(...seqRangeJoin(ranges))
    .where(
      and(
        inArray(juniorThreadEvents.type, [
          "structured_event",
          ...CORE_COST_EVENT_TYPES,
        ]),
        sql`${cost} >= 0`,
        legacyNotCopiedByFork(),
      ),
    )
    .groupBy(juniorThreadEvents.conversationId, namespace, name);
}

async function readOperationsByThread(
  app: Pick<AppContext, "config" | "state">,
  db: JuniorDatabase,
  watermarks: readonly ThreadEventWatermark[],
): Promise<Map<string, OperationSums[]>> {
  const latest = new Map<string, { seq: number; originMs: number }>();
  for (const { conversationId, seq, originMs } of watermarks) {
    if (seq !== null && originMs !== null) {
      latest.set(conversationId, { seq, originMs });
    }
  }
  const state = app.state;
  const watermarkEntries = [...latest];
  const cachedValues = await getStateValues(
    state,
    watermarkEntries.map(([conversationId]) =>
      auxiliaryCostCacheKey(conversationId),
    ),
  );
  const entries = watermarkEntries.map(([conversationId, watermark], index) => {
    const cached = auxiliaryCostCacheSchema.safeParse(cachedValues[index]).data;
    const base =
      cached &&
      cached.seq <= watermark.seq &&
      cached.originMs === watermark.originMs
        ? cached
        : undefined;
    return { base, conversationId, watermark };
  });
  const ranges = entries.flatMap(({ base, conversationId, watermark }) =>
    watermark.seq > (base?.seq ?? -1)
      ? [{ conversationId, fromSeq: base?.seq ?? -1, toSeq: watermark.seq }]
      : [],
  );
  const deltas = ranges.length > 0 ? await sumOperationCosts(db, ranges) : [];

  const result = new Map<string, OperationSums[]>();
  const writes: Array<{ key: string; value: AuxiliaryCostCache }> = [];
  for (const { base, conversationId, watermark } of entries) {
    if (base && base.seq === watermark.seq) {
      result.set(conversationId, base.operations);
      continue;
    }
    const operations = [
      ...mergeOperations([
        ...(base?.operations ?? []),
        ...deltas.flatMap(({ conversationId: deltaId, ...operation }) =>
          deltaId === conversationId ? [operation] : [],
        ),
      ]).values(),
    ];
    result.set(conversationId, operations);
    writes.push({
      key: auxiliaryCostCacheKey(conversationId),
      value: { ...watermark, operations },
    });
  }
  await setStateValues(state, writes, AUXILIARY_COST_CACHE_TTL_MS);
  return result;
}

export async function readThreadAuxiliaryCostsFromSql(
  app: Pick<AppContext, "config" | "state">,
  db: JuniorDatabase,
  scope: ThreadSubtreeScope,
): Promise<Map<string, ThreadTreeAuxiliaryCosts>> {
  if (isEmptySubtreeScope(scope)) return new Map();

  const watermarks = await readSubtreeEventWatermarks(db, scope);
  const operationsByConversation = await readOperationsByThread(
    app,
    db,
    watermarks,
  );
  const membersByScope = new Map<string, string[]>();
  for (const { scopeConversationId, conversationId } of watermarks) {
    const members = membersByScope.get(scopeConversationId) ?? [];
    members.push(conversationId);
    membersByScope.set(scopeConversationId, members);
  }

  const result = new Map<string, ThreadTreeAuxiliaryCosts>();
  for (const [scopeConversationId, members] of membersByScope) {
    let childAgentCostUsd = 0;
    for (const member of members) {
      if (member === scopeConversationId) continue;
      for (const operation of operationsByConversation.get(member) ?? []) {
        childAgentCostUsd = addCostUsd(childAgentCostUsd, operation.costUsd);
      }
    }
    const operations = [
      ...mergeOperations(
        members.flatMap((member) => operationsByConversation.get(member) ?? []),
      ).values(),
    ].sort(
      (left, right) =>
        compareText(left.namespace, right.namespace) ||
        compareText(left.name, right.name),
    );
    if (operations.length === 0) continue;
    result.set(scopeConversationId, {
      total: {
        costUsd: operations.reduce(
          (total, operation) => addCostUsd(total, operation.costUsd),
          0,
        ),
        operations,
      },
      ...(childAgentCostUsd > 0 ? { childAgentCostUsd } : undefined),
    });
  }
  return result;
}
