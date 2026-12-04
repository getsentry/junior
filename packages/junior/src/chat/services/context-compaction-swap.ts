/**
 * Swap a background summary of history up to `markSeq` in place of a blocking
 * summary call: retained user messages, the summary, then later messages. A
 * stale summary is discarded. A running one stands in for a limited time from
 * its durable request, so a yield does not reset it. Below the input limit the
 * Turn defers, and at the limit it polls.
 */
import type { AppContext } from "@/app/context-types";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type {
  ConversationEvent,
  HistoryReplacementResult,
} from "@/chat/conversations/history";
import { loadConversationProjection } from "@/chat/conversations/projection";
import {
  contextProvenance,
  type ConversationMessageProvenance,
} from "@/chat/conversations/provenance";
import { setSpanAttributes } from "@/chat/logging";
import { loadLatestBackgroundCompaction } from "@/chat/services/background-compaction";
import { historyItemFromPiMessage } from "@/core/history/items";
import type { PiMessage } from "@/chat/pi/messages";
import { foldSystemMessages } from "@/chat/pi/agent-history";
import type { ContextSummary } from "@/chat/agent/context-summary";
import { trimTrailingAssistantMessages } from "@/chat/pi/transcript";
import {
  calculateContextCompactionTargetTokens,
  getAgentContextCompactionTriggerTokens,
  getAgentContextInputLimitTokens,
} from "@/chat/services/context-budget";
import {
  compactActiveContextIfNeeded,
  renderCompactionSummary,
  selectRetainedUserMessageEntries,
  summarizedRuntimeContextMessage,
  userMessage,
  type ActiveContextCompactionArgs,
} from "@/chat/services/context-compaction";
import {
  type CommittedHistory,
  type CompactContextResult,
  type CompactionPlan,
  type CompactionWrite,
} from "@/chat/services/context-compaction-plan";
import {
  estimateHistoryTokens,
  estimateReplacementTokens,
} from "@/chat/services/context-compaction-tokens";
import { appendPluginCompactionContext } from "@/chat/plugins/compaction-context";
import { withCompactionSpan } from "@/chat/services/context-compaction-telemetry";
import { trimToolResults } from "@/chat/services/tool-result-trimming";

/** How long after its request a running summary replaces a blocking one. */
const RUNNING_SUMMARY_WAIT_MS = 45_000;
const RUNNING_SUMMARY_POLL_MS = 1_000;

type LatestBackgroundCompaction = NonNullable<
  Awaited<ReturnType<typeof loadLatestBackgroundCompaction>>
>;

type PreparedCompaction = Extract<
  ConversationEvent["data"],
  { type: "compaction_prepared"; outcome: "ready" }
>;

/**
 * Why a ready summary was not used (`app.compaction.discard_reason`).
 * `conflict`: another replacement committed first. `split_tool_call`: the
 * mark falls between a tool call and its result.
 */
type DiscardReason =
  | "conflict"
  | "history_version_changed"
  | "over_target"
  | "split_tool_call";

interface ReplacementEntry {
  message: PiMessage;
  provenance: ConversationMessageProvenance;
  sourceEventSeq?: number | undefined;
}

/** Compare a message across a durable commit, which drops undefined fields. */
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

/**
 * Swap a ready prepared summary into history, defer to one that is still
 * running, or run today's capacity compaction when none can be used.
 * `write` commits the replacement.
 */
export async function compactWithPreparedSummary(
  args: ActiveContextCompactionArgs,
  summarize: (
    messages: PiMessage[],
    signal?: AbortSignal,
  ) => Promise<ContextSummary>,
  write: CompactionWrite,
): Promise<CompactContextResult> {
  const swapped = await swapPreparedCompaction(args, write);
  // After a conflict the active messages are stale. A blocking summary
  // would write them over the other replacement. A deferred swap waits for
  // the running summary instead.
  if (
    swapped.compacted ||
    swapped.reason === "history_conflict" ||
    swapped.reason === "deferred"
  ) {
    return swapped;
  }
  return await compactActiveContextIfNeeded(args, summarize, write);
}

/**
 * Poll until the running summary of `request` has a result, the History
 * changes, or the wait ends. Return the newest fact at that time.
 */
async function waitForRunningSummary(
  app: Pick<AppContext, "stores">,
  conversationId: string,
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
    latest = await loadLatestBackgroundCompaction(app, conversationId);
  }
  /* oxlint-enable no-await-in-loop */
  return latest;
}

/**
 * Replace history above the compaction threshold with a ready prepared
 * summary, or defer to one that is still running.
 */
async function swapPreparedCompaction(
  args: ActiveContextCompactionArgs,
  write: CompactionWrite,
): Promise<CompactContextResult> {
  const pendingMessages = args.pendingMessages ?? [];
  const sourceMessages = [
    ...args.piMessages,
    ...pendingMessages.map((entry) => entry.message),
    ...(args.appendedLater ?? []),
  ];
  const triggerTokens = getAgentContextCompactionTriggerTokens(
    args.modelId,
    args.contextWindowTokens,
  );
  const estimatedTokens = estimateHistoryTokens(
    sourceMessages,
    args.modelId,
    args.requestOverheadTokens,
  );
  if (estimatedTokens <= triggerTokens) {
    return { compacted: false, reason: "below_threshold" };
  }
  const first = await loadLatestBackgroundCompaction(
    args.app,
    args.conversationId,
  );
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
          args.conversationId,
          first,
          waitUntilMs,
          args.signal,
        );
        setSpanAttributes({
          "app.compaction.wait.timed_out":
            latest?.event.seq === first.event.seq,
        });
        // Another replacement committed during the wait, so the active
        // messages are stale. A swap or a blocking summary would write them
        // over the newer history.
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
      // The request is older than the wait, the job failed, or the wait
      // ended. A blocking compaction can still follow at the threshold.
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
        projection: await loadConversationProjection(args.app, {
          conversationId: args.conversationId,
        }),
        triggerTokens,
      },
      write,
    );
  });
}

/**
 * Swap a ready prepared summary into an idle Conversation's history. The
 * caller decides the size and keeps Runs out until this returns, and
 * `beforeReplace` throws once it can't. `shouldReplace` decides from the
 * estimated size, and `write` commits the replacement. A running summary is
 * not awaited: the caller warms instead.
 */
export async function swapPreparedCompactionOnIdle(args: {
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >;
  beforeReplace: () => Promise<void>;
  conversationId: string;
  modelId: string;
  contextWindowTokens: number;
  requestOverheadTokens: number;
  shouldReplace: (replacementTokens: number) => boolean;
  write: CompactionWrite;
}): Promise<CompactContextResult> {
  const latest = await loadLatestBackgroundCompaction(
    args.app,
    args.conversationId,
  );
  const prepared = latest?.event.data;
  if (
    !latest ||
    prepared?.type !== "compaction_prepared" ||
    prepared.outcome !== "ready"
  ) {
    return { compacted: false };
  }
  return await withCompactionSpan("idle", "swap", async () => {
    setSpanAttributes({
      "app.compaction.prepared.age_ms": Math.max(
        0,
        Date.now() - latest.event.createdAtMs,
      ),
    });
    if (prepared.historyVersion !== latest.historyVersion) {
      return discard("history_version_changed");
    }
    const projection = await loadConversationProjection(args.app, {
      conversationId: args.conversationId,
    });
    return await applyPreparedSummary(
      {
        app: args.app,
        conversationId: args.conversationId,
        mode: "idle",
        modelId: args.modelId,
        contextWindowTokens: args.contextWindowTokens,
        piMessages: projection.messages,
        requestOverheadTokens: args.requestOverheadTokens,
      },
      prepared,
      {
        beforeReplace: args.beforeReplace,
        shouldReplace: args.shouldReplace,
        estimatedTokens: estimateHistoryTokens(
          projection.messages,
          args.modelId,
          args.requestOverheadTokens,
        ),
        historyVersion: latest.historyVersion,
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
  beforeReplace?: () => Promise<void>;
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
  await budget.beforeReplace?.();
  const result = await write(args.app, args.conversationId, plan, "swap");
  if (result.reason === "history_conflict") {
    return { ...discard("conflict"), reason: "history_conflict" };
  }
  setSpanAttributes({
    "app.compaction.outcome": "applied",
    "app.compaction.summary_chars": prepared.summary.length,
  });
  return result;
}

/**
 * Build the replacement that swaps in a prepared summary, or say why not.
 * It writes nothing.
 */
async function planPreparedSwap(
  args: ActiveContextCompactionArgs,
  prepared: PreparedCompaction,
  budget: SwapBudget,
): Promise<CompactionPlan | CompactContextResult> {
  const pendingMessages = args.pendingMessages ?? [];
  const { projection } = budget;
  // The committed history is a prefix of the active messages. Only that
  // prefix has source events, so the mark is found there.
  const committedLength = committedPrefixLength(
    args.piMessages,
    projection.messages,
  );
  const firstAfterMark = projection.seqs
    .slice(0, committedLength)
    .findIndex((seq) => seq > prepared.markSeq);
  const markIndex = firstAfterMark === -1 ? committedLength : firstAfterMark;
  const summarized = args.piMessages.slice(0, markIndex);
  const kept = args.piMessages.slice(markIndex);
  // A tool result must follow its call. A mark between them is not a safe cut.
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
  // Kept system messages stay in place. The summarized ones fold into one
  // that directly follows the summary, as in a full compaction.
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
          args.conversationId,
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
          reason: "capacity",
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

/** Write a compaction plan as the Conversation's next History version. */
export async function writeCompactionPlan(
  app: Pick<AppContext, "stores">,
  conversationId: string,
  plan: CompactionPlan,
): Promise<CompactContextResult> {
  const { expectedHistoryVersion } = plan;
  const result = await app.stores.events.replaceHistory(
    conversationId,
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

/** The event seq of each replacement entry after `replaceHistory`. */
function replacementSeqs(
  replacement: readonly { sourceEventSeq?: number | undefined }[],
  result: HistoryReplacementResult,
): number[] {
  if (result.status !== "replaced") {
    throw new Error("A conflicting history replacement has no seqs");
  }
  return replacement.map((entry) => entry.sourceEventSeq ?? result.seq);
}
