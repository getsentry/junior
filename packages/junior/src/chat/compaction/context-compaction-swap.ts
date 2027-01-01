import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { ThreadEvent, HistoryReplacementResult } from "@/threads/history";
import { loadThreadProjection } from "@/threads/projection";
import {
  contextProvenance,
  type ThreadMessageProvenance,
} from "@/chat/provenance";
import { setSpanAttributes } from "@/chat/logging";
import {
  distillationHooks,
  loadLatestBackgroundCompaction,
} from "@/chat/compaction/background-compaction";
import { historyItemFromPiMessage } from "@/core/history/items";
import type { PiMessage } from "@/core/model/pi-messages";
import { foldSystemMessages } from "@/chat/pi/agent-history";
import type { ContextSummary } from "@/chat/compaction/context-summary";
import { trimTrailingAssistantMessages } from "@/chat/pi/transcript";
import {
  calculateContextCompactionTargetTokens,
  getAgentContextCompactionTriggerTokens,
  getAgentContextInputLimitTokens,
} from "@/chat/pi/context-budget";
import {
  compactActiveContextIfNeeded,
  renderCompactionSummary,
  selectRetainedUserMessageEntries,
  summarizedRuntimeContextMessage,
  userMessage,
  type ActiveContextCompactionArgs,
  estimateSourceTokens,
} from "@/chat/compaction/context-compaction";
import {
  type CommittedHistory,
  type CompactContextResult,
  type CompactionPlan,
  type CompactionWrite,
} from "@/chat/compaction/context-compaction-plan";
import {
  estimateHistoryTokens,
  estimateReplacementTokens,
} from "@/chat/compaction/context-compaction-tokens";
import { appendPluginCompactionContext } from "@/chat/plugin-hooks/compaction-context";
import type { DistilledHistory } from "@/chat/core-hooks/core-registration";
import { withCompactionSpan } from "@/chat/compaction/context-compaction-telemetry";
import type { CompactionDetails } from "@/threads/compaction-event";
import { trimToolResults } from "@/chat/compaction/tool-result-trimming";

const RUNNING_SUMMARY_WAIT_MS = 45_000;
const RUNNING_SUMMARY_POLL_MS = 1_000;

type LatestBackgroundCompaction = NonNullable<
  Awaited<ReturnType<typeof loadLatestBackgroundCompaction>>
>;

type PreparedCompaction =
  | Pick<
      Extract<
        ThreadEvent["data"],
        { type: "compaction_prepared"; outcome: "ready" }
      >,
      "markSeq" | "summary"
    >
  | Pick<DistilledHistory, "coveredSeq" | "spanAttributes" | "summary">;

type DiscardReason =
  | "conflict"
  | "history_version_changed"
  | "not_smaller"
  | "over_target"
  | "split_tool_call";

interface ReplacementEntry {
  message: PiMessage;
  provenance: ThreadMessageProvenance;
  sourceEventSeq?: number | undefined;
}

function durableIdentity(message: PiMessage): unknown {
  const { role, timestamp, content, toolCallId } = message as {
    role?: unknown;
    timestamp?: unknown;
    content?: unknown;
    toolCallId?: unknown;
  };
  return JSON.parse(JSON.stringify({ role, timestamp, content, toolCallId }));
}

function committedPrefixLength(
  messages: PiMessage[],
  committed: PiMessage[],
): number {
  const limit = Math.min(messages.length, committed.length);
  for (let index = 0; index < limit; index += 1) {
    if (
      !isDeepStrictEqual(
        durableIdentity(messages[index]!),
        durableIdentity(committed[index]!),
      )
    ) {
      return index;
    }
  }
  return limit;
}

function discard(reason: DiscardReason): CompactContextResult {
  setSpanAttributes({
    "app.compaction.outcome": "discarded",
    "app.compaction.discard_reason": reason,
  });
  return { compacted: false };
}

export async function compactWithPreparedSummary(
  args: ActiveContextCompactionArgs,
  summarize: (
    messages: PiMessage[],
    signal?: AbortSignal,
  ) => Promise<ContextSummary>,
  write: CompactionWrite,
): Promise<CompactContextResult> {
  const swapped = await swapPreparedCompaction(args, write);
  if (
    swapped.compacted ||
    swapped.reason === "history_conflict" ||
    swapped.reason === "deferred"
  ) {
    return swapped;
  }
  return await compactActiveContextIfNeeded(args, summarize, write);
}

async function waitForRunningSummary(
  app: Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "coreRegistrations">,
  threadId: string,
  request: LatestBackgroundCompaction,
  waitUntilMs: number,
  signal: AbortSignal | undefined,
): Promise<LatestBackgroundCompaction | undefined> {
  let latest: LatestBackgroundCompaction | undefined = request;
  /* oxlint-disable no-await-in-loop -- Poll until the summary changes or the wait ends. */
  while (latest?.event.seq === request.event.seq && Date.now() < waitUntilMs) {
    await sleep(
      Math.min(RUNNING_SUMMARY_POLL_MS, waitUntilMs - Date.now()),
      undefined,
      { signal },
    );
    latest = await loadLatestBackgroundCompaction(app, threadId);
  }
  /* oxlint-enable no-await-in-loop */
  return latest;
}

async function swapPreparedCompaction(
  args: ActiveContextCompactionArgs,
  write: CompactionWrite,
): Promise<CompactContextResult> {
  const triggerTokens = getAgentContextCompactionTriggerTokens(
    args.modelId,
    args.contextWindowTokens,
  );
  const estimatedTokens = estimateSourceTokens(args);
  if (estimatedTokens <= triggerTokens) {
    return { compacted: false, reason: "below_threshold" };
  }
  const distilled = await distillationHooks(args.app)?.replacement(args);
  if (distilled) {
    const swapped = await withCompactionSpan(
      args.mode,
      "swap",
      async () =>
        await applyPreparedSummary(
          args,
          distilled,
          {
            estimatedTokens,
            historyVersion: distilled.historyVersion,
            projection: await loadThreadProjection(args.app, args),
            triggerTokens,
          },
          write,
        ),
    );
    if (swapped.compacted || swapped.reason === "history_conflict") {
      return swapped;
    }
  }
  const first = await loadLatestBackgroundCompaction(args.app, args.threadId);
  if (!first) {
    return { compacted: false };
  }
  return await withCompactionSpan(args.mode, "swap", async () => {
    let latest: LatestBackgroundCompaction | undefined = first;
    if (first.event.data.type === "compaction_requested") {
      const waitUntilMs = first.event.createdAtMs + RUNNING_SUMMARY_WAIT_MS;
      setSpanAttributes({
        "app.compaction.request.age_ms": Math.max(
          0,
          Date.now() - first.event.createdAtMs,
        ),
      });
      if (Date.now() < waitUntilMs) {
        if (
          estimatedTokens <
          getAgentContextInputLimitTokens(
            args.modelId,
            args.contextWindowTokens,
          )
        ) {
          setSpanAttributes({ "app.compaction.outcome": "deferred" });
          return { compacted: false, reason: "deferred" };
        }
        await args.onCompactionStart?.();
        latest = await waitForRunningSummary(
          args.app,
          args.threadId,
          first,
          waitUntilMs,
          args.signal,
        );
        setSpanAttributes({
          "app.compaction.wait.timed_out":
            latest?.event.seq === first.event.seq,
        });
        if (latest?.historyVersion !== first.historyVersion) {
          return {
            ...discard("history_version_changed"),
            reason: "history_conflict",
          };
        }
      }
    }
    const prepared = latest?.event.data;
    if (
      !latest ||
      prepared?.type !== "compaction_prepared" ||
      prepared.outcome !== "ready"
    ) {
      setSpanAttributes({ "app.compaction.outcome": "not_ready" });
      return { compacted: false };
    }
    const { event, historyVersion } = latest;
    setSpanAttributes({
      "app.compaction.prepared.age_ms": Math.max(
        0,
        Date.now() - event.createdAtMs,
      ),
    });
    if (prepared.historyVersion !== historyVersion) {
      return discard("history_version_changed");
    }
    return await applyPreparedSummary(
      args,
      prepared,
      {
        estimatedTokens,
        historyVersion,
        projection: await loadThreadProjection(args.app, {
          threadId: args.threadId,
        }),
        triggerTokens,
      },
      write,
    );
  });
}

export async function swapPreparedCompactionOnIdle(args: {
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">;
  threadId: string;
  modelId: string;
  contextWindowTokens: number;
  requestOverheadTokens: number;
  shouldReplace: (replacementTokens: number) => boolean;
  write: CompactionWrite;
}): Promise<CompactContextResult> {
  const distilled = await distillationHooks(args.app)?.replacement(args);
  const latest = distilled
    ? undefined
    : await loadLatestBackgroundCompaction(args.app, args.threadId);
  const ready = latest?.event.data;
  const prepared =
    distilled ??
    (ready?.type === "compaction_prepared" && ready.outcome === "ready"
      ? ready
      : undefined);
  if (!prepared) {
    return { compacted: false };
  }
  return await withCompactionSpan("idle", "swap", async () => {
    if (latest) {
      setSpanAttributes({
        "app.compaction.prepared.age_ms": Math.max(
          0,
          Date.now() - latest.event.createdAtMs,
        ),
      });
      if (prepared.historyVersion !== latest.historyVersion) {
        return discard("history_version_changed");
      }
    }
    const projection = await loadThreadProjection(args.app, {
      threadId: args.threadId,
    });
    return await applyPreparedSummary(
      {
        app: args.app,
        threadId: args.threadId,
        mode: "idle",
        modelId: args.modelId,
        contextWindowTokens: args.contextWindowTokens,
        piMessages: projection.messages,
        requestOverheadTokens: args.requestOverheadTokens,
      },
      prepared,
      {
        shouldReplace: args.shouldReplace,
        estimatedTokens: estimateHistoryTokens(
          projection.messages,
          args.modelId,
          args.requestOverheadTokens,
        ),
        historyVersion: prepared.historyVersion,
        projection,
        triggerTokens: getAgentContextCompactionTriggerTokens(
          args.modelId,
          args.contextWindowTokens,
        ),
      },
      args.write,
    );
  });
}

interface SwapBudget {
  estimatedTokens: number;
  historyVersion: number;
  projection: CommittedHistory;
  shouldReplace?: (replacementTokens: number) => boolean;
  triggerTokens: number;
}

async function applyPreparedSummary(
  args: ActiveContextCompactionArgs,
  prepared: PreparedCompaction,
  budget: SwapBudget,
  write: CompactionWrite,
): Promise<CompactContextResult> {
  const plan = await planPreparedSwap(args, prepared, budget);
  if (!("replacement" in plan)) return plan;
  args.signal?.throwIfAborted();
  const result = await write(args.app, args.threadId, plan, "swap");
  if (result.reason === "history_conflict") {
    return { ...discard("conflict"), reason: "history_conflict" };
  }
  setSpanAttributes({
    "app.compaction.outcome": "applied",
    "app.compaction.reason": compactionReason(prepared),
    "app.compaction.summary_chars": prepared.summary.length,
    ...("coveredSeq" in prepared ? prepared.spanAttributes : undefined),
  });
  return result;
}

function compactionReason(
  prepared: PreparedCompaction,
): CompactionDetails["reason"] {
  return "coveredSeq" in prepared ? "distillation" : "capacity";
}

function firstKeptIndex(
  prepared: PreparedCompaction,
  seqs: readonly number[],
): number {
  if ("coveredSeq" in prepared) {
    return seqs.lastIndexOf(prepared.coveredSeq) + 1;
  }
  const index = seqs.findIndex((seq) => seq > prepared.markSeq);
  return index === -1 ? seqs.length : index;
}

async function planPreparedSwap(
  args: ActiveContextCompactionArgs,
  prepared: PreparedCompaction,
  budget: SwapBudget,
): Promise<CompactionPlan | CompactContextResult> {
  const pendingMessages = args.pendingMessages ?? [];
  const { projection } = budget;
  const committedLength = committedPrefixLength(
    args.piMessages,
    projection.messages,
  );
  const markIndex = firstKeptIndex(
    prepared,
    projection.seqs.slice(0, committedLength),
  );
  if (markIndex === 0 && "coveredSeq" in prepared) {
    return discard("conflict");
  }
  const summarized = args.piMessages.slice(0, markIndex);
  const kept = args.piMessages.slice(markIndex);
  if ((kept[0] as { role?: unknown } | undefined)?.role === "toolResult") {
    return discard("split_tool_call");
  }

  const retained: ReplacementEntry[] = selectRetainedUserMessageEntries(
    trimTrailingAssistantMessages(summarized),
  ).map((entry) => ({
    message: entry.message,
    provenance: projection.provenance[entry.sourceIndex]!,
    sourceEventSeq: projection.seqs[entry.sourceIndex],
  }));
  const contextMessage = summarizedRuntimeContextMessage(summarized, [
    ...kept,
    ...pendingMessages.map((entry) => entry.message),
  ]);
  const keptEntries: ReplacementEntry[] = kept.map((message, offset) => {
    const index = markIndex + offset;
    return index < committedLength
      ? {
          message,
          provenance: projection.provenance[index]!,
          sourceEventSeq: projection.seqs[index],
        }
      : { message, provenance: contextProvenance };
  });
  const { entries: trimmedEntries, trimming } = trimToolResults(keptEntries);
  const systemMessage = foldSystemMessages(summarized);
  const replacement: ReplacementEntry[] = [
    ...(contextMessage
      ? [{ message: contextMessage, provenance: contextProvenance }]
      : []),
    ...retained,
    {
      message: userMessage(
        await appendPluginCompactionContext(
          args.app,
          renderCompactionSummary(prepared.summary),
          args.threadId,
        ),
      ),
      provenance: contextProvenance,
    },
    ...(systemMessage
      ? [{ message: systemMessage, provenance: contextProvenance }]
      : []),
    ...trimmedEntries,
  ];
  const messages = replacement.map((entry) => entry.message);
  const replacementTokens = estimateReplacementTokens(
    [
      ...messages,
      ...pendingMessages.map((entry) => entry.message),
      ...(args.appendedLater ?? []),
    ],
    args.modelId,
    args.requestOverheadTokens,
  );
  const targetTokens = calculateContextCompactionTargetTokens(
    budget.triggerTokens,
  );
  setSpanAttributes({
    "app.compaction.input.estimate": budget.estimatedTokens,
    "app.compaction.replacement.estimate": replacementTokens,
    "app.compaction.threshold": budget.triggerTokens,
    "app.compaction.carried_messages": kept.length,
    "app.compaction.carried.estimate": estimateReplacementTokens(
      trimmedEntries.map((entry) => entry.message),
      args.modelId,
    ),
    "app.compaction.trimmed_results": trimming.trimmedResults,
    "app.compaction.trimmed_chars": trimming.removedChars,
  });
  if (replacementTokens > targetTokens) {
    return discard("over_target");
  }
  if ("coveredSeq" in prepared && replacementTokens >= budget.estimatedTokens) {
    return discard("not_smaller");
  }
  if (budget.shouldReplace && !budget.shouldReplace(replacementTokens)) {
    setSpanAttributes({ "app.compaction.outcome": "declined" });
    return { compacted: false };
  }

  return {
    entries: replacement,
    expectedHistoryVersion: budget.historyVersion,
    replacement: {
      createdAtMs: Date.now(),
      data: {
        type: "compaction",
        modelId: args.modelId,
        details: {
          reason: compactionReason(prepared),
          estimatedInputTokens: budget.estimatedTokens,
          replacementInputTokens: replacementTokens,
          triggerTokens: budget.triggerTokens,
          inputLimitTokens: getAgentContextInputLimitTokens(
            args.modelId,
            args.contextWindowTokens,
          ),
          inputMessageCount: args.piMessages.length + pendingMessages.length,
          retainedMessageCount:
            retained.length + kept.length + pendingMessages.length,
          summaryChars: prepared.summary.length,
        },
        summary: prepared.summary,
        replacementHistory: replacement.map((entry) => ({
          item: historyItemFromPiMessage(entry.message, entry.provenance),
          ...(entry.sourceEventSeq === undefined
            ? undefined
            : { sourceEventSeq: entry.sourceEventSeq }),
        })),
      },
    },
  };
}

export async function writeCompactionPlan(
  app: Pick<ThreadsContext, "stores">,
  threadId: string,
  plan: CompactionPlan,
): Promise<CompactContextResult> {
  const { expectedHistoryVersion } = plan;
  const result = await app.stores.events.replaceHistory(
    threadId,
    plan.replacement,
    ...(expectedHistoryVersion === undefined
      ? []
      : [{ expectedHistoryVersion }]),
  );
  if (result.status === "conflict") {
    return { compacted: false, reason: "history_conflict" };
  }
  return {
    compacted: true,
    piMessages: plan.entries.map((entry) => entry.message),
    piMessageSeqs: replacementSeqs(plan.entries, result),
  };
}

function replacementSeqs(
  replacement: readonly { sourceEventSeq?: number | undefined }[],
  result: HistoryReplacementResult,
): number[] {
  if (result.status !== "replaced") {
    throw new Error("A conflicting history replacement has no seqs");
  }
  return replacement.map((entry) => entry.sourceEventSeq ?? result.seq);
}
