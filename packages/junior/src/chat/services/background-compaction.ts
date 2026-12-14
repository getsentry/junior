import type { AppContext } from "@/app/context-types";
import {
  Agent,
  type AgentMessage,
  type AgentTool,
  type ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import {
  getInitialSystemMessage,
  getSystemMessageText,
  type Tool,
} from "@earendil-works/pi-ai";
import {
  buildAgentModelRequest,
  CONTEXT_COMPACTION_PROMPT_NAME,
  ContextSummaryError,
  requestContextSummary,
  type ContextSummary,
} from "@/chat/agent/context-summary";
import {
  runWithThreadPrivacy,
  type ThreadPrivacy,
} from "@/chat/thread-privacy";
import type { ThreadEvent } from "@/threads/history";
import { createContextImageFitter } from "@/chat/images/model-fit";
import { logWarn, setSpanAttributes, withLogContext } from "@/chat/logging";
import {
  type AgentRequestStreamFn,
  withAgentRequest,
} from "@/chat/pi/agent-history";
import { getGatewayApiKey } from "@/chat/pi/client";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import { projectThreadEvents } from "@/chat/pi/thread-events";
import { tracedModelStreamFor } from "@/chat/pi/model-streams";
import { withChatStreamTelemetry } from "@/chat/pi/chat-span";
import { QUEUE_SIGNATURE_MAX_AGE_MS } from "@/queue/sign";
import { getAgentBackgroundCompactionMarkTokens } from "@/chat/services/context-budget";
import { withCompactionSpan } from "@/chat/services/context-compaction-telemetry";
import { findProviderError } from "@/chat/services/provider-error";
import {
  backgroundCompactionId,
  type BackgroundCompactionMessage,
  type BackgroundCompactionQueue,
} from "./background-compaction-queue";

const MAX_FAILED_ATTEMPTS = 2;
const REQUEST_TIMEOUT_MS = 10 * 60 * 1000;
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
  conversationPrivacy: ThreadPrivacy;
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

export function agentRequestPrefix(agent: Agent): BackgroundRequestPrefix {
  const { messages, thinkingLevel, tools } = agent.state;
  const leading = getInitialSystemMessage(messages);
  return {
    systemPrompt: leading ? getSystemMessageText(leading) : "",
    thinkingLevel,
    tools: tools.map((tool) => ({
      name: tool.name,
      label: tool.label,
      description: tool.description,
      // oxlint-disable-next-line typescript/no-unsafe-assignment
      parameters: tool.parameters,
      ...(tool.constrainedSampling === undefined
        ? undefined
        : { constrainedSampling: tool.constrainedSampling }),
    })),
  };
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
      return false;
    }
    if (prepared || nowMs - event.createdAtMs >= REQUEST_TIMEOUT_MS) {
      failed += 1;
    } else {
      return false;
    }
  }
  return failed < MAX_FAILED_ATTEMPTS;
}

export async function loadLatestBackgroundCompaction(
  app: Pick<AppContext, "stores">,
  conversationId: string,
) {
  const store = app.stores.events;
  const [historyVersion, page] = await Promise.all([
    store.loadCurrentHistoryVersion(conversationId),
    store.query(conversationId, {
      limit: 1,
      types: ["compaction_requested", "compaction_prepared"],
    }),
  ]);
  const event = page.events.at(-1);
  return event && event.historyVersion === historyVersion
    ? { event, historyVersion }
    : undefined;
}

function waitsForUse(event: ThreadEvent, nowMs: number): boolean {
  if (event.data.type === "compaction_requested") {
    return nowMs - event.createdAtMs < REQUEST_TIMEOUT_MS;
  }
  return (
    event.data.type === "compaction_prepared" && event.data.outcome === "ready"
  );
}

export async function requestBackgroundCompaction(
  app: Pick<AppContext, "state" | "stores" | "gatewayProviderCopies">,
  args: {
    conversationId: string;
    conversationPrivacy: ThreadPrivacy | undefined;
    modelId: string;
    contextWindowTokens: number;
    queue: BackgroundCompactionQueue | undefined;
    history: AgentMessage[];
    prefix: () => BackgroundRequestPrefix | undefined;
  },
): Promise<void> {
  if (!args.queue) {
    return;
  }
  const inputSize = lastRequestInputSize(args.history);
  if (
    inputSize === undefined ||
    inputSize <
      getAgentBackgroundCompactionMarkTokens(
        args.modelId,
        args.contextWindowTokens,
      )
  ) {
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
  app: Pick<AppContext, "state" | "stores" | "gatewayProviderCopies">,
  args: {
    conversationId: string;
    conversationPrivacy: ThreadPrivacy | undefined;
    inputSize: number;
    modelId: string;
    queue: BackgroundCompactionQueue;
    prefix: () => BackgroundRequestPrefix | undefined;
  },
): Promise<void> {
  const nowMs = Date.now();
  const eventStore = app.stores.events;
  const latest = await loadLatestBackgroundCompaction(app, args.conversationId);
  if (latest) {
    if (waitsForUse(latest.event, nowMs)) {
      return;
    }
    const facts = await Promise.all([
      eventStore.loadEventsOfType(args.conversationId, "compaction_requested"),
      eventStore.loadEventsOfType(args.conversationId, "compaction_prepared"),
    ]);
    if (!mayRequest(facts.flat(), latest.historyVersion, nowMs)) {
      return;
    }
  }
  const events = await eventStore.loadCurrentHistory(args.conversationId);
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
    conversationId: args.conversationId,
    historyVersion,
    markSeq,
  };
  const prefix = args.prefix();
  if (prefix) {
    const snapshot: RequestSnapshot = {
      ...prefix,
      conversationPrivacy: args.conversationPrivacy ?? "private",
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
    args.conversationId,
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
  app: Pick<
    AppContext,
    "config" | "state" | "stores" | "gatewayProviderCopies"
  >,
  message: BackgroundCompactionMessage,
  options: { enqueuedAtMs?: number; streamFn?: AgentRequestStreamFn } = {},
): Promise<void> {
  const startedAtMs = Date.now();
  await withLogContext({ conversationId: message.conversationId }, () =>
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

async function prepareSummary(
  app: Pick<
    AppContext,
    "config" | "state" | "stores" | "gatewayProviderCopies"
  >,
  message: BackgroundCompactionMessage,
  streamFn: AgentRequestStreamFn | undefined,
): Promise<JobOutcome> {
  const eventStore = app.stores.events;
  const state = app.state;
  const events = await eventStore.loadCurrentHistory(message.conversationId);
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
      | { outcome: "ready"; summary: string; costUsd?: number }
      | { outcome: "failed"; errorType: string; costUsd?: number },
  ): Promise<JobOutcome> => {
    const currentVersion = await eventStore.loadCurrentHistoryVersion(
      message.conversationId,
    );
    if (currentVersion !== message.historyVersion) {
      await state.delete(snapshotKey(message));
      return "stale";
    }
    await eventStore.append(
      message.conversationId,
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
  let summary: ContextSummary;
  try {
    summary = await runWithThreadPrivacy(
      snapshot.conversationPrivacy,
      async () => {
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
          sessionId: message.conversationId,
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
      },
    );
  } catch (error) {
    return await writePrepared({
      outcome: "failed",
      errorType: failureLabel(error, signal),
      ...(error instanceof ContextSummaryError && error.costUsd !== undefined
        ? { costUsd: error.costUsd }
        : undefined),
    });
  }
  const outcome = await writePrepared({ outcome: "ready", ...summary });
  if (outcome === "ready") {
    setSpanAttributes({
      "app.compaction.summary_chars": summary.summary.length,
      "app.compaction.ready_ms": Date.now() - request.createdAtMs,
    });
  }
  return outcome;
}
