import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import {
  Agent,
  type AgentMessage,
  type AgentTool,
  type ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import { type Tool } from "@earendil-works/pi-ai";
import {
  buildAgentModelRequest,
  CONTEXT_COMPACTION_PROMPT_NAME,
  ContextSummaryError,
  requestContextSummary,
  type ContextSummary,
} from "@/chat/compaction/context-summary";
import { runWithThreadPrivacy } from "@/chat/thread-privacy";
import type { ThreadPrivacy } from "@/records/thread-values";
import type { ThreadEvent } from "@/threads/history";
import { piMessageFromHistoryItem } from "@/core/history/items";
import { createContextImageFitter } from "@/chat/images/model-fit";
import { logWarn, setSpanAttributes, withLogContext } from "@/chat/logging";
import {
  type AgentRequestStreamFn,
  withAgentRequest,
} from "@/chat/pi/agent-history";
import { getGatewayApiKey } from "@/chat/pi/client";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import { projectThreadEvents } from "@/threads/pi-messages";
import { tracedModelStreamFor } from "@/chat/pi/model-streams";
import { withChatStreamTelemetry } from "@/chat/pi/chat-span";
import { QUEUE_SIGNATURE_MAX_AGE_MS } from "@/queue/sign";
import type {
  CoreHooksContext,
  HistorySummaryHooks,
} from "@/chat/core-hooks/core-registration";
import { withCompactionSpan } from "@/chat/compaction/context-compaction-telemetry";
import { findProviderError } from "@/chat/pi/provider-error";
import {
  backgroundCompactionId,
  type BackgroundCompactionMessage,
  type BackgroundCompactionQueue,
} from "@/chat/compaction/background-compaction-queue";

const MAX_FAILED_ATTEMPTS = 2;
const MAX_TOKENS_AFTER_READY_SUMMARY = 30_000;
const REQUEST_TIMEOUT_MS = 10 * 60 * 1000;
const HOOK_SUMMARY_TIMEOUT_MS = 4 * 60 * 1000;
const MODEL_SUMMARY_RESERVE_MS = 60 * 1000;
export const SNAPSHOT_TTL_MS = QUEUE_SIGNATURE_MAX_AGE_MS;

export interface BackgroundRequestPrefix {
  systemPrompt: string;
  thinkingLevel: ThinkingLevel;
  tools: Array<
    Pick<AgentTool, "constrainedSampling" | "description" | "label" | "name"> &
      Pick<Tool, "parameters">
  >;
}

interface RequestSnapshot extends BackgroundRequestPrefix {
  threadPrivacy: ThreadPrivacy;
  inputSize: number;
  modelId: string;
}

function snapshotKey(message: BackgroundCompactionMessage): string {
  return `${backgroundCompactionId(message)}:snapshot`;
}

export function lastRequestInputSize(
  messages: AgentMessage[],
): number | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "assistant") {
      const { input, cacheRead, cacheWrite } = message.usage;
      return input + cacheRead + cacheWrite;
    }
  }
  return undefined;
}

function mayRequest(
  events: ThreadEvent[],
  historyVersion: number,
  nowMs: number,
): boolean {
  const outcomes = new Map<number, "ready" | "failed">();
  for (const event of events) {
    if (
      event.data.type === "compaction_prepared" &&
      event.data.historyVersion === historyVersion
    ) {
      outcomes.set(event.data.markSeq, event.data.outcome);
    }
  }
  let failed = 0;
  for (const event of events) {
    if (
      event.data.type !== "compaction_requested" ||
      event.data.historyVersion !== historyVersion
    ) {
      continue;
    }
    const prepared = outcomes.get(event.data.markSeq);
    if (prepared === "ready") {
      failed = 0;
    } else if (prepared || nowMs - event.createdAtMs >= REQUEST_TIMEOUT_MS) {
      failed += 1;
    } else {
      return false;
    }
  }
  return failed < MAX_FAILED_ATTEMPTS;
}

export async function loadLatestBackgroundCompaction(
  app: Pick<ThreadsContext, "stores">,
  threadId: string,
) {
  const store = app.stores.events;
  const [historyVersion, page] = await Promise.all([
    store.loadCurrentHistoryVersion(threadId),
    store.query(threadId, {
      limit: 1,
      types: ["compaction_requested", "compaction_prepared"],
    }),
  ]);
  const event = page.events.at(-1);
  return event && event.historyVersion === historyVersion
    ? { event, historyVersion }
    : undefined;
}

export function historySummaryHooks(
  app: CoreHooksContext,
): HistorySummaryHooks | undefined {
  return app.coreRegistrations.find(
    ({ coreHooks }) => coreHooks?.historySummary,
  )?.coreHooks?.historySummary;
}

export async function loadDistilledCompactions(
  app: Pick<ThreadsContext, "stores">,
  threadId: string,
) {
  const events = await app.stores.events.loadCurrentEventsOfTypes(threadId, [
    "compaction_prepared",
  ]);
  return events.flatMap(({ data, historyVersion }) =>
    data.type === "compaction_prepared" &&
    data.outcome === "ready" &&
    data.coveredSeq !== undefined &&
    data.historyVersion === historyVersion
      ? [{ ...data, coveredSeq: data.coveredSeq }]
      : [],
  );
}

async function inputSizeAt(
  app: Pick<ThreadsContext, "stores">,
  threadId: string,
  seq: number,
): Promise<number | undefined> {
  const { events } = await app.stores.events.query(threadId, {
    beforeSeq: seq + 1,
    limit: 1,
    types: ["assistant_message"],
  });
  const data = events[0]?.data;
  return data?.type === "assistant_message"
    ? lastRequestInputSize([piMessageFromHistoryItem(data)])
    : undefined;
}

async function waitsForUse(
  app: Pick<ThreadsContext, "stores">,
  threadId: string,
  event: ThreadEvent,
  inputSize: number,
  nowMs: number,
): Promise<boolean> {
  if (event.data.type === "compaction_requested") {
    return nowMs - event.createdAtMs < REQUEST_TIMEOUT_MS;
  }
  if (
    event.data.type !== "compaction_prepared" ||
    event.data.outcome !== "ready"
  ) {
    return false;
  }
  const summarized = await inputSizeAt(app, threadId, event.data.markSeq);
  return (
    summarized === undefined ||
    inputSize - summarized <= MAX_TOKENS_AFTER_READY_SUMMARY
  );
}

export async function requestBackgroundCompaction(
  app: Pick<BaseContext, "state"> &
    Pick<ThreadsContext, "stores"> &
    GatewayProvidersContext,
  args: {
    threadId: string;
    threadPrivacy: ThreadPrivacy | undefined;
    modelId: string;
    markTokens: number;
    queue: BackgroundCompactionQueue | undefined;
    history: AgentMessage[];
    prefix: () => BackgroundRequestPrefix | undefined;
  },
): Promise<void> {
  if (!args.queue) {
    return;
  }
  const inputSize = lastRequestInputSize(args.history);
  if (inputSize === undefined || inputSize < args.markTokens) {
    return;
  }
  try {
    await requestAboveMark(app, { ...args, inputSize, queue: args.queue });
  } catch (error) {
    logWarn("context_compaction.background.request_failed", {
      "error.type": error instanceof Error ? error.name : typeof error,
    });
  }
}

async function requestAboveMark(
  app: Pick<BaseContext, "state"> &
    Pick<ThreadsContext, "stores"> &
    GatewayProvidersContext,
  args: {
    threadId: string;
    threadPrivacy: ThreadPrivacy | undefined;
    inputSize: number;
    modelId: string;
    queue: BackgroundCompactionQueue;
    prefix: () => BackgroundRequestPrefix | undefined;
  },
): Promise<void> {
  const nowMs = Date.now();
  const eventStore = app.stores.events;
  const latest = await loadLatestBackgroundCompaction(app, args.threadId);
  if (latest) {
    if (
      await waitsForUse(app, args.threadId, latest.event, args.inputSize, nowMs)
    ) {
      return;
    }
    const facts = await Promise.all([
      eventStore.loadEventsOfType(args.threadId, "compaction_requested"),
      eventStore.loadEventsOfType(args.threadId, "compaction_prepared"),
    ]);
    if (!mayRequest(facts.flat(), latest.historyVersion, nowMs)) {
      return;
    }
  }
  const events = await eventStore.loadCurrentHistory(args.threadId);
  const historyVersion = events[0]?.historyVersion;
  if (
    historyVersion === undefined ||
    !mayRequest(events, historyVersion, nowMs)
  ) {
    return;
  }
  const projection = projectThreadEvents(events);
  const markSeq = Math.max(
    projection.seqs.at(-1) ?? -1,
    projection.replacementSeq ?? -1,
  );
  if (markSeq < 0) {
    return;
  }

  const message = {
    threadId: args.threadId,
    historyVersion,
    markSeq,
  };
  const prefix = args.prefix();
  if (prefix) {
    const snapshot: RequestSnapshot = {
      ...prefix,
      threadPrivacy: args.threadPrivacy ?? "private",
      inputSize: args.inputSize,
      modelId: args.modelId,
    };
    await app.state.set(
      snapshotKey(message),
      JSON.parse(JSON.stringify(snapshot)),
      SNAPSHOT_TTL_MS,
    );
  }
  const appended = await eventStore.append(
    args.threadId,
    [
      {
        idempotencyKey: `${backgroundCompactionId(message)}:requested`,
        createdAtMs: nowMs,
        data: {
          type: "compaction_requested",
          markSeq,
          historyVersion,
          modelId: args.modelId,
        },
      },
    ],
    { activity: "preserve" },
  );
  if (appended.length === 0) {
    return;
  }
  await args.queue.send(message);
}

function failureLabel(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) {
    return "timeout";
  }
  if (
    error instanceof ContextSummaryError &&
    error.failure !== "request_failed"
  ) {
    return error.failure;
  }
  const providerError = findProviderError(error);
  return providerError ? `provider_${providerError.kind}` : "summary_error";
}

type JobOutcome = "ready" | "failed" | "stale" | "duplicate";

export async function processBackgroundCompaction(
  app: Pick<BaseContext, "config" | "state"> &
    Pick<ThreadsContext, "stores"> &
    CoreHooksContext &
    GatewayProvidersContext,
  message: BackgroundCompactionMessage,
  options: { enqueuedAtMs?: number; streamFn?: AgentRequestStreamFn } = {},
): Promise<void> {
  const startedAtMs = Date.now();
  await withLogContext({ threadId: message.threadId }, () =>
    withCompactionSpan("background", "summary", async () => {
      setSpanAttributes({
        "app.compaction.mark_seq": message.markSeq,
        "app.compaction.history_version": message.historyVersion,
        ...(options.enqueuedAtMs === undefined
          ? undefined
          : {
              "app.compaction.queue_wait_ms": Math.max(
                0,
                startedAtMs - options.enqueuedAtMs,
              ),
            }),
      });
      const outcome = await prepareSummary(app, message, options.streamFn);
      setSpanAttributes({ "app.compaction.outcome": outcome });
    }),
  );
}

function replacementSummary(
  events: ThreadEvent[],
  replacementSeq: number | undefined,
): string | undefined {
  const data = events.find(({ seq }) => seq === replacementSeq)?.data;
  return data?.type === "compaction" || data?.type === "handoff"
    ? data.summary
    : undefined;
}

async function prepareSummary(
  app: Pick<BaseContext, "config" | "state"> &
    Pick<ThreadsContext, "stores"> &
    CoreHooksContext &
    GatewayProvidersContext,
  message: BackgroundCompactionMessage,
  streamFn: AgentRequestStreamFn | undefined,
): Promise<JobOutcome> {
  const eventStore = app.stores.events;
  const state = app.state;
  const events = await eventStore.loadCurrentHistory(message.threadId);
  const isThisRequest = (event: ThreadEvent) =>
    (event.data.type === "compaction_requested" ||
      event.data.type === "compaction_prepared") &&
    event.data.historyVersion === message.historyVersion &&
    event.data.markSeq === message.markSeq;
  const request = events.find(
    (event) =>
      isThisRequest(event) && event.data.type === "compaction_requested",
  );
  if (request?.data.type !== "compaction_requested") {
    await state.delete(snapshotKey(message));
    return "stale";
  }
  const requested = request.data;
  if (
    events.some(
      (event) =>
        isThisRequest(event) && event.data.type === "compaction_prepared",
    )
  ) {
    return "duplicate";
  }

  const writePrepared = async (
    result:
      | {
          outcome: "ready";
          summary: string;
          coveredSeq?: number;
          costUsd?: number;
        }
      | { outcome: "failed"; errorType: string; costUsd?: number },
  ): Promise<JobOutcome> => {
    const currentVersion = await eventStore.loadCurrentHistoryVersion(
      message.threadId,
    );
    if (currentVersion !== message.historyVersion) {
      await state.delete(snapshotKey(message));
      return "stale";
    }
    await eventStore.append(
      message.threadId,
      [
        {
          idempotencyKey: `${backgroundCompactionId(message)}:prepared`,
          createdAtMs: Date.now(),
          data: {
            type: "compaction_prepared",
            markSeq: message.markSeq,
            historyVersion: message.historyVersion,
            modelId: requested.modelId,
            ...result,
          },
        },
      ],
      { activity: "preserve" },
    );
    await state.delete(snapshotKey(message));
    if (result.outcome === "failed") {
      setSpanAttributes({ "error.type": result.errorType });
    }
    return result.outcome;
  };

  const remainingMs = request.createdAtMs + REQUEST_TIMEOUT_MS - Date.now();
  if (remainingMs <= 0) {
    return await writePrepared({ outcome: "failed", errorType: "timeout" });
  }
  const snapshot = await state.get<RequestSnapshot>(snapshotKey(message));
  if (!snapshot) {
    return await writePrepared({
      outcome: "failed",
      errorType: "snapshot_missing",
    });
  }
  setSpanAttributes({ "app.compaction.input.size": snapshot.inputSize });
  const projection = projectThreadEvents(events, {
    maxSeq: message.markSeq,
  });

  const signal = AbortSignal.timeout(remainingMs);
  const hookTimeoutMs = Math.min(
    HOOK_SUMMARY_TIMEOUT_MS,
    remainingMs - MODEL_SUMMARY_RESERVE_MS,
  );
  const hooked = await runWithThreadPrivacy(snapshot.threadPrivacy, async () =>
    hookTimeoutMs > 0
      ? await historySummaryHooks(app)?.summarize(
          {
            threadId: message.threadId,
            modelId: snapshot.modelId,
            replacementSeq: projection.replacementSeq,
            replacementSummary: replacementSummary(
              events,
              projection.replacementSeq,
            ),
            entries: projection.messages.map((entry, index) => ({
              message: entry,
              provenance: projection.provenance[index]!,
              seq: projection.seqs[index]!,
            })),
          },
          AbortSignal.timeout(hookTimeoutMs),
        )
      : undefined,
  );
  if (hooked?.ready) {
    return await writePrepared({
      outcome: "ready",
      ...hooked.ready,
      costUsd: hooked.costUsd,
    });
  }
  const withHookCost = (costUsd: number | undefined) =>
    hooked || costUsd !== undefined
      ? { costUsd: (hooked?.costUsd ?? 0) + (costUsd ?? 0) }
      : undefined;
  let summary: ContextSummary;
  try {
    summary = await runWithThreadPrivacy(snapshot.threadPrivacy, async () => {
      const summaryStreamFn = withChatStreamTelemetry(
        {
          attributes: {
            "gen_ai.agent.name": app.config.bot.name,
            "gen_ai.prompt.name": CONTEXT_COMPACTION_PROMPT_NAME,
          },
        },
        streamFn ?? tracedModelStreamFor(app),
      );
      const tools = snapshot.tools.map((tool) => ({
        ...tool,
        execute: async () => {
          throw new Error("Background compaction does not run tools");
        },
      }));
      const agent = new Agent({
        getApiKey: () => getGatewayApiKey(app.config.aiGateway.apiKey),
        sessionId: message.threadId,
        transformContext: createContextImageFitter(),
        streamFn: withAgentRequest(summaryStreamFn, {
          systemPrompt: snapshot.systemPrompt,
          tools,
        }),
        initialState: {
          systemPrompt: snapshot.systemPrompt,
          model: resolveGatewayModel(snapshot.modelId),
          thinkingLevel: snapshot.thinkingLevel,
          tools,
        },
      });
      return await requestContextSummary(
        await buildAgentModelRequest(agent, projection.messages, signal),
        summaryStreamFn,
      );
    });
  } catch (error) {
    return await writePrepared({
      outcome: "failed",
      errorType: failureLabel(error, signal),
      ...withHookCost(
        error instanceof ContextSummaryError ? error.costUsd : undefined,
      ),
    });
  }
  const outcome = await writePrepared({
    outcome: "ready",
    ...summary,
    ...withHookCost(summary.costUsd),
  });
  if (outcome === "ready") {
    setSpanAttributes({
      "app.compaction.summary_chars": summary.summary.length,
      "app.compaction.ready_ms": Date.now() - request.createdAtMs,
    });
  }
  return outcome;
}
