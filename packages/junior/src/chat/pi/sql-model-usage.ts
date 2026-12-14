import type { AppContext } from "@/app/context-types";
import { and, eq, sql, type SQL } from "drizzle-orm";
import * as z from "zod";
import { legacyNotInheritedByForkChild } from "@/chat/child-agents/fork-history";
import { legacyNotCopiedByFork } from "@/threads/fork";
import {
  readSubtreeEventWatermarks,
  seqRangeJoin,
  type SeqRange,
} from "@/threads/sql/event-watermarks";
import type { ThreadSubtreeMembers } from "@/threads/sql/subtree";
import type { JuniorSqlDatabase } from "@/db/db";
import { getStateValues, setStateValues } from "@/chat/state/adapter";
import { juniorThreadEvents } from "@/db/schema";
import {
  agentTurnUsageSchema,
  hasAgentTurnUsage,
  type AgentTurnCost,
  type AgentTurnUsage,
} from "@/usage";

const assistantCall = sql`jsonb_to_record(${juniorThreadEvents.payload})
  as assistant_call(provider jsonb, model jsonb, usage jsonb)`;
const provider = sql`assistant_call.provider`;
const model = sql`assistant_call.model`;
const usage = sql`assistant_call.usage`;
const cost = sql`${usage}->'cost'`;

function nonnegativeNumber(
  source: SQL,
  field: string,
  fallbackField?: string,
  floor = false,
): SQL<number | null> {
  const value = (name: string) =>
    sql`case
      when jsonb_typeof(${source}->${name}) = 'number'
        and (${source}->>${name})::numeric >= 0
      then ${floor ? sql`floor((${source}->>${name})::numeric)` : sql`(${source}->>${name})::numeric`}
    end`;
  const primary = value(field);
  return fallbackField
    ? sql<number | null>`coalesce(${primary}, ${value(fallbackField)})`
    : sql<number | null>`${primary}`;
}

function token(field: string, fallbackField?: string): SQL<number | null> {
  return nonnegativeNumber(usage, field, fallbackField, true);
}

function summed(value: SQL<number | null>): SQL<number | null> {
  return sql<number | null>`sum(${value})::double precision`;
}

function summedCost(value: SQL<number | null>): SQL<number | null> {
  return sql<number | null>`round(sum(${value}), 12)::double precision`;
}

function messageTotalTokens(args: {
  input: SQL<number | null>;
  output: SQL<number | null>;
  cacheRead: SQL<number | null>;
  cacheWrite: SQL<number | null>;
}): SQL<number | null> {
  const { input, output, cacheRead, cacheWrite } = args;
  return sql<number | null>`case
    when ${input} is not null
      or ${output} is not null
      or ${cacheRead} is not null
      or ${cacheWrite} is not null
    then coalesce(${input}, 0)
      + coalesce(${output}, 0)
      + coalesce(${cacheRead}, 0)
      + coalesce(${cacheWrite}, 0)
    else ${token("totalTokens")}
  end`;
}

function definedNumber(value: number | null): number | undefined {
  return value === null ? undefined : value;
}

const modelUsageSumsSchema = z.object({
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  cachedInputTokens: z.number().nullable(),
  cacheCreationTokens: z.number().nullable(),
  reasoningTokens: z.number().nullable(),
  totalTokens: z.number().nullable(),
  costInput: z.number().nullable(),
  costOutput: z.number().nullable(),
  costCacheRead: z.number().nullable(),
  costCacheWrite: z.number().nullable(),
  costTotal: z.number().nullable(),
});
type ModelUsageSums = z.infer<typeof modelUsageSumsSchema>;
const COST_FIELDS = new Set<keyof ModelUsageSums>([
  "costInput",
  "costOutput",
  "costCacheRead",
  "costCacheWrite",
  "costTotal",
]);

function usageFromRow(row: ModelUsageSums): AgentTurnUsage | undefined {
  const components = {
    inputTokens: definedNumber(row.inputTokens),
    outputTokens: definedNumber(row.outputTokens),
    cachedInputTokens: definedNumber(row.cachedInputTokens),
    cacheCreationTokens: definedNumber(row.cacheCreationTokens),
  };
  const costFields: AgentTurnCost = {
    input: definedNumber(row.costInput),
    output: definedNumber(row.costOutput),
    cacheRead: definedNumber(row.costCacheRead),
    cacheWrite: definedNumber(row.costCacheWrite),
    total: definedNumber(row.costTotal),
  };
  const definedCost = Object.fromEntries(
    Object.entries(costFields).filter(([, value]) => value !== undefined),
  ) as AgentTurnCost;
  const result: AgentTurnUsage = {
    ...Object.fromEntries(
      Object.entries(components).filter(([, value]) => value !== undefined),
    ),
    ...(row.reasoningTokens === null
      ? undefined
      : { reasoningTokens: row.reasoningTokens }),
    ...(row.totalTokens === null
      ? undefined
      : { totalTokens: row.totalTokens }),
    ...(Object.keys(definedCost).length > 0
      ? { cost: definedCost }
      : undefined),
  };
  return hasAgentTurnUsage(result)
    ? agentTurnUsageSchema.parse(result)
    : undefined;
}

async function sumModelUsage(
  executor: JuniorSqlDatabase,
  ranges: readonly SeqRange[],
): Promise<
  Array<ModelUsageSums & { conversationId: string; modelId: string }>
> {
  const modelText = sql`(${model} #>> '{}')`;
  const modelId = sql<string>`case
    when position('/' in coalesce(${modelText}, '')) > 0
      then ${modelText}
    else concat(${provider} #>> '{}', '/', ${modelText})
  end`;
  const inputTokens = token("input", "inputTokens");
  const outputTokens = token("output", "outputTokens");
  const cachedInputTokens = token("cacheRead", "cachedInputTokens");
  const cacheCreationTokens = token("cacheWrite", "cacheCreationTokens");
  return await executor
    .db()
    .select({
      conversationId: juniorThreadEvents.conversationId,
      modelId,
      inputTokens: summed(inputTokens),
      outputTokens: summed(outputTokens),
      cachedInputTokens: summed(cachedInputTokens),
      cacheCreationTokens: summed(cacheCreationTokens),
      reasoningTokens: summed(token("reasoning", "reasoningTokens")),
      totalTokens: summed(
        messageTotalTokens({
          input: inputTokens,
          output: outputTokens,
          cacheRead: cachedInputTokens,
          cacheWrite: cacheCreationTokens,
        }),
      ),
      costInput: summedCost(nonnegativeNumber(cost, "input")),
      costOutput: summedCost(nonnegativeNumber(cost, "output")),
      costCacheRead: summedCost(nonnegativeNumber(cost, "cacheRead")),
      costCacheWrite: summedCost(nonnegativeNumber(cost, "cacheWrite")),
      costTotal: summedCost(nonnegativeNumber(cost, "total")),
    })
    .from(juniorThreadEvents)
    .innerJoin(...seqRangeJoin(ranges))
    .crossJoinLateral(assistantCall)
    .where(
      and(
        eq(juniorThreadEvents.type, "assistant_message"),
        legacyNotCopiedByFork(),
        legacyNotInheritedByForkChild(),
        sql`jsonb_typeof(${provider}) = 'string'`,
        sql`jsonb_typeof(${model}) = 'string'`,
        sql`coalesce(${provider} #>> '{}', '') <> ''`,
        sql`coalesce(${modelText}, '') <> ''`,
      ),
    )
    .groupBy(juniorThreadEvents.conversationId, modelId);
}

const modelUsageCacheSchema = z.object({
  seq: z.number().int(),
  originMs: z.number(),
  models: z.record(z.string(), modelUsageSumsSchema),
});
type ModelUsageCache = z.infer<typeof modelUsageCacheSchema>;
const MODEL_USAGE_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function modelUsageCacheKey(conversationId: string): string {
  return `conversation-model-usage:v2:${conversationId}`;
}

function addSums(
  field: keyof ModelUsageSums,
  left: number | null,
  right: number | null,
): number | null {
  if (left === null) return right;
  if (right === null) return left;
  return COST_FIELDS.has(field)
    ? Number((left + right).toFixed(12))
    : left + right;
}

function mergeSums(
  left: ModelUsageSums | undefined,
  right: ModelUsageSums,
): ModelUsageSums {
  if (!left) return right;
  const merged = { ...right };
  for (const field of modelUsageSumsSchema.keyof().options) {
    merged[field] = addSums(field, left[field], right[field]);
  }
  return merged;
}

function mergeModels(
  target: ModelUsageCache["models"],
  models: ModelUsageCache["models"],
): void {
  for (const [modelId, sums] of Object.entries(models)) {
    target[modelId] = mergeSums(target[modelId], sums);
  }
}

export async function readThreadModelUsageFromSql(
  app: Pick<AppContext, "config" | "state">,
  executor: JuniorSqlDatabase,
  subtree: ThreadSubtreeMembers,
): Promise<Array<{ modelId: string; usage: AgentTurnUsage }>> {
  const watermarks = (
    await readSubtreeEventWatermarks(executor.db(), subtree)
  ).flatMap(({ conversationId, seq, originMs }) =>
    seq === null || originMs === null
      ? []
      : [{ conversationId, seq, originMs }],
  );
  const state = app.state;
  const cachedValues = await getStateValues(
    state,
    watermarks.map(({ conversationId }) => modelUsageCacheKey(conversationId)),
  );
  const entries = watermarks.map((watermark, index) => {
    const cached = modelUsageCacheSchema.safeParse(cachedValues[index]).data;
    const base =
      cached &&
      cached.seq <= watermark.seq &&
      cached.originMs === watermark.originMs
        ? cached
        : undefined;
    return { base, watermark };
  });
  const ranges = entries.flatMap(({ base, watermark }) =>
    watermark.seq > (base?.seq ?? -1)
      ? [
          {
            conversationId: watermark.conversationId,
            fromSeq: base?.seq ?? -1,
            toSeq: watermark.seq,
          },
        ]
      : [],
  );
  const deltas = ranges.length > 0 ? await sumModelUsage(executor, ranges) : [];

  const models: ModelUsageCache["models"] = {};
  const writes: Array<{ key: string; value: ModelUsageCache }> = [];
  for (const { base, watermark } of entries) {
    const { conversationId, seq, originMs } = watermark;
    if (base && base.seq === seq) {
      mergeModels(models, base.models);
      continue;
    }
    const entryModels = { ...base?.models };
    for (const { conversationId: deltaId, modelId, ...sums } of deltas) {
      if (deltaId === conversationId) {
        entryModels[modelId] = mergeSums(entryModels[modelId], sums);
      }
    }
    mergeModels(models, entryModels);
    writes.push({
      key: modelUsageCacheKey(conversationId),
      value: { seq, originMs, models: entryModels },
    });
  }
  await setStateValues(state, writes, MODEL_USAGE_CACHE_TTL_MS);

  return Object.entries(models)
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .flatMap(([modelId, sums]) => {
      const modelUsage = usageFromRow(sums);
      return modelUsage ? [{ modelId, usage: modelUsage }] : [];
    });
}
