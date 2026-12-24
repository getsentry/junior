import type { PluginTaskContext } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import { setSpanAttributes } from "@/chat/logging";
import {
  idleCompactionRuns,
  lastRequestInputSize,
} from "@/chat/compaction/background-compaction";
import { getAgentIdleCompactionMarkTokens } from "@/chat/pi/context-budget";
import { findGatewayModel } from "@/chat/pi/gateway-models";
import { loadAgentHistory } from "@/core/history/read";
import { usdToMicroUsd } from "@/db/micro-usd";
import {
  expectedCalls,
  priceReplacement,
  replacementPays,
  workerMicroUsd,
} from "./economics";
import {
  fitsObservationLimit,
  lastModelId,
  loadObservations,
  observationsRecordedEvent,
  turnModelCalls,
  type RecordedObservations,
} from "./events";
import {
  pendingSegments,
  renderSegment,
  SEGMENT_TOKENS,
  sourceEntries,
  type SourceEntry,
} from "./history";
import { threadOptedIn } from "./preference";
import {
  CONSOLIDATION_SYSTEM,
  consolidationUser,
  DISTILLATION_SYSTEM,
  distillationUser,
} from "./prompt";

const LOCK_TTL_MS = 10 * 60 * 1000;
const MAX_OUTPUT_TOKENS = 4_096;
const OBSERVATION_TOKENS_PER_SEGMENT = 2_048;
const RAW_TAIL_TOKENS = 20_000;
const CONSOLIDATE_ABOVE_CHARS = 12_000;

const observerOutputSchema = z
  .object({
    observations: z.string().min(1).describe("One dated observation per line."),
  })
  .strict();

type ObserveOutcome =
  | "written"
  | "not_opted_in"
  | "no_model"
  | "no_segment"
  | "not_economical"
  | "too_long"
  | "stale";

type ObserverApp = Pick<BaseContext, "config" | "sql"> &
  Pick<ThreadsContext, "stores">;

export async function observeCompletedTurn(
  app: ObserverApp,
  ctx: PluginTaskContext,
): Promise<void> {
  const locked = await ctx.state.withLock(
    `observe:${ctx.threadId}`,
    LOCK_TTL_MS,
    () => observe(app, ctx),
  );
  setSpanAttributes({
    "app.distillation.outcome": locked.acquired ? locked.value : "busy",
  });
}

async function observe(
  app: ObserverApp,
  ctx: PluginTaskContext,
): Promise<ObserveOutcome> {
  if (!(await threadOptedIn(app, ctx.threadId))) {
    return "not_opted_in";
  }
  const history = await loadAgentHistory(
    { executor: app.sql },
    ctx.threadId,
    new Set(),
  );
  const modelId = lastModelId(history.entries);
  if (!modelId || !findGatewayModel(modelId)) {
    return "no_model";
  }
  const previous = await loadObservations(
    app,
    ctx.threadId,
    history.historyVersion,
  );
  const all = sourceEntries(history.entries, ctx.turnId, -1, modelId);
  const afterSeq = previous?.throughSeq ?? -1;
  const segments = pendingSegments(all.filter((entry) => entry.seq > afterSeq));
  const historyTokens = all.reduce((sum, entry) => sum + entry.tokens, 0);
  setSpanAttributes({
    "app.distillation.history_tokens": historyTokens,
    "app.distillation.pending_segments": segments.length,
  });
  if (segments.length === 0) {
    return "no_segment";
  }
  const requestTokens =
    lastRequestInputSize(history.entries.map((entry) => entry.message)) ?? 0;
  const mayCompactOnIdle =
    idleCompactionRuns(app) &&
    requestTokens >=
      getAgentIdleCompactionMarkTokens(
        modelId,
        app.config.bot.contextWindowTokens,
      );
  setSpanAttributes({
    "app.distillation.may_compact_on_idle": mayCompactOnIdle,
  });
  if (
    !mayCompactOnIdle &&
    !observerPays(app, {
      modelId,
      historyTokens,
      calls: expectedCalls(turnModelCalls(history.entries, ctx.turnId)),
    })
  ) {
    return "not_economical";
  }
  const observed = await observeSegments(ctx, segments, previous);
  setSpanAttributes({
    "app.distillation.observations_written": segments.length,
    "app.distillation.observations_chars": observed.observations.length,
    "app.distillation.worker_cost_micro_usd": observed.costMicroUsd,
  });
  if (!fitsObservationLimit(observed.observations)) {
    return "too_long";
  }
  const currentVersion = await app.stores.events.loadCurrentHistoryVersion(
    ctx.threadId,
  );
  if (currentVersion !== history.historyVersion) {
    return "stale";
  }
  await ctx.events.emit(
    observationsRecordedEvent({
      historyVersion: history.historyVersion,
      throughSeq: segments.at(-1)!.at(-1)!.seq,
      observations: observed.observations,
      workerCostMicroUsd:
        (previous?.workerCostMicroUsd ?? 0) + observed.costMicroUsd,
    }),
  );
  return "written";
}

function observerPays(
  app: Pick<BaseContext, "config">,
  args: { modelId: string; historyTokens: number; calls: number },
): boolean {
  const removedTokens = Math.max(0, args.historyTokens - RAW_TAIL_TOKENS);
  const outputTokens =
    Math.ceil(removedTokens / SEGMENT_TOKENS) * OBSERVATION_TOKENS_PER_SEGMENT;
  const price = priceReplacement({
    modelId: args.modelId,
    rawTokens: args.historyTokens,
    replacementTokens: args.historyTokens - removedTokens + outputTokens,
    expectedCalls: args.calls,
    rawCacheWarm: true,
    workerMicroUsd: workerMicroUsd({
      modelId: app.config.bot.fastModelId,
      inputTokens: removedTokens,
      outputTokens,
    }),
  });
  setSpanAttributes({
    "app.distillation.expected_calls": args.calls,
    "app.distillation.estimated_savings_ratio": price?.savingsRatio,
  });
  return replacementPays(price);
}

async function observeSegments(
  ctx: PluginTaskContext,
  segments: readonly SourceEntry[][],
  previous: RecordedObservations | undefined,
): Promise<{ observations: string; costMicroUsd: number }> {
  let costMicroUsd = 0;
  const complete = async (system: string, prompt: string) => {
    const result = await ctx.model.completeObject({
      system,
      prompt,
      schema: observerOutputSchema,
      maxTokens: MAX_OUTPUT_TOKENS,
    });
    costMicroUsd += usdToMicroUsd(result.costUsd ?? 0);
    return result.object.observations.trim();
  };
  const added: string[] = [];
  /* oxlint-disable no-await-in-loop -- Each segment reads the observations of the one before it. */
  for (const segment of segments) {
    const prior = added.at(-1) ?? previous?.observations;
    added.push(
      await complete(
        DISTILLATION_SYSTEM,
        distillationUser({
          date: new Date(segment[0]!.message.timestamp)
            .toISOString()
            .slice(0, 10),
          messages: renderSegment(segment),
          ...(prior ? { priorObservations: prior } : undefined),
        }),
      ),
    );
  }
  /* oxlint-enable no-await-in-loop */
  const joined = [previous?.observations, ...added]
    .filter((text) => text !== undefined)
    .join("\n");
  const observations =
    joined.length > CONSOLIDATE_ABOVE_CHARS
      ? await complete(
          CONSOLIDATION_SYSTEM,
          consolidationUser({
            segments: added,
            ...(previous ? { previousMeta: previous.observations } : undefined),
          }),
        )
      : joined;
  return { observations, costMicroUsd };
}
