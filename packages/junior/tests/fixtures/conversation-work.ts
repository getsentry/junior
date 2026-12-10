import { type AppContext } from "@/app/context";
import { EVENT_SEARCH_REGISTRATION_NAME } from "@/conversations/event-embedding";
import {
  createVercelPluginTaskSender,
  type PluginTaskQueueMessage,
} from "@/chat/plugins/task-queue";
import {
  processPluginTask,
  type SendPluginTask,
} from "@/chat/plugins/task-runner";
import { slackEventsApiEnvelope } from "./slack/factories/events";
import { setTimeout as delay } from "node:timers/promises";
import type { Lock, StateAdapter } from "chat";
import { vi } from "vitest";
import type { JsonValue } from "@earendil-works/pi-ai";
import {
  createFauxCore,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import type { Destination } from "@sentry/junior-plugin-api";
import { createConversationWork } from "@/chat/app/conversation-work";
import { runHeartbeat } from "@/chat/agent-dispatch/heartbeat";
import { createIdentityDispatcher } from "@/chat/agent-dispatch/identity";
import { createEventAppPublisher } from "@/chat/events/app-publisher";
import type { JuniorRuntimeServiceOverrides } from "@/chat/app/services";
import { executeAgentRun } from "@/chat/agent";
import type { AgentRun } from "@/chat/agent/types";
import type { AgentRunner } from "@/chat/runtime/agent-runner";
import {
  getTurnRequestDeadline,
  runWithNewTurnRequestDeadline,
  runWithTurnRequestDeadline,
} from "@/chat/runtime/request-deadline";
import type {
  ConversationQueueMessage,
  ConversationQueueSendOptions,
  ConversationWorkQueue,
} from "@/chat/task-execution/queue";
import {
  CONVERSATION_BY_ACTIVITY_INDEX_KEY,
  CONVERSATION_WORK_LEASE_TTL_MS,
  type InboundMessage,
} from "@/chat/task-execution/store";
import { saveTurnCheckpoint } from "@/chat/task-execution/checkpoint";
import { processConversationQueueMessage } from "@/chat/task-execution/vercel-callback";
import { handleSlackWebhook } from "@/chat/ingress/slack-webhook";
import { createJuniorSlackAdapter } from "@/chat/slack/adapter";
import { slackApiOutbox } from "./slack-api-outbox";
import { createSlackWebhookTestClient } from "./slack/webhook-client";
import { createWaitUntilCollector } from "./wait-until";
import { readProxyProperty } from "./proxy-property";
import { fauxRequestStream } from "./model-stream";
import type { AgentRequestStreamFn } from "@/chat/pi/agent-history";

export const CONVERSATION_ID = "slack:C123:1712345.0001";
export const SLACK_DESTINATION = {
  platform: "slack",
  teamId: "T123",
  channelId: "C123",
} as const satisfies Destination;
export const SLACK_BOT_USER_ID = "U0BOT";
export const SLACK_SIGNING_SECRET = "slack-signature-fixture";

export interface ConversationQueueSendRecord {
  conversationId: string;
  delayMs?: number;
  idempotencyKey?: string;
}

interface QueueSendHold {
  entered: () => void;
  release: Promise<unknown>;
}

/**
 * In-memory queue adapter for tests that need queue delivery plus send introspection.
 *
 * `send` behaves like the production queue handoff: it records send attempts and
 * makes accepted payloads available for callback-style delivery through
 * `takeMessage`.
 */
export class ConversationWorkQueueTestAdapter implements ConversationWorkQueue {
  #idempotentMessageIds = new Map<string, string>();
  #queuedMessages: Array<{
    message: ConversationQueueMessage;
    availableAtMs: number;
  }> = [];
  #rejectSends = false;
  #sendHolds: QueueSendHold[] = [];
  #sendAttempts: ConversationQueueSendRecord[] = [];
  #sentRecords: ConversationQueueSendRecord[] = [];

  allowSends(): void {
    this.#rejectSends = false;
  }

  clearSentRecords(): void {
    this.#sendAttempts = [];
    this.#sentRecords = [];
  }

  hasQueuedMessages(): boolean {
    return this.#queuedMessages.length > 0;
  }

  queuedMessages(): ConversationQueueMessage[] {
    return this.#queuedMessages.map(({ message }) => ({ ...message }));
  }

  rejectSends(): void {
    this.#rejectSends = true;
  }

  sendAttempts(): ConversationQueueSendRecord[] {
    return this.#sendAttempts.map((record) => ({ ...record }));
  }

  sentRecords(): ConversationQueueSendRecord[] {
    return this.#sentRecords.map((record) => ({ ...record }));
  }

  /** Hold the next send open after it records the queued payload. */
  holdNextSendUntil(release: Promise<unknown>): Promise<void> {
    return new Promise((entered) => {
      this.#sendHolds.push({ entered, release });
    });
  }

  async send(
    message: ConversationQueueMessage,
    options?: ConversationQueueSendOptions,
  ): Promise<{ messageId: string }> {
    if (this.#rejectSends) {
      throw new Error("queue unavailable");
    }
    const record: ConversationQueueSendRecord = {
      conversationId: message.conversationId,
    };
    if (options?.delayMs !== undefined) {
      record.delayMs = options.delayMs;
    }
    if (options?.idempotencyKey !== undefined) {
      record.idempotencyKey = options.idempotencyKey;
    }
    this.#sendAttempts.push(record);
    const duplicateMessageId = options?.idempotencyKey
      ? this.#idempotentMessageIds.get(options.idempotencyKey)
      : undefined;
    if (duplicateMessageId) {
      return { messageId: duplicateMessageId };
    }
    const messageId = `queue-${this.#sentRecords.length + 1}`;
    this.#queuedMessages.push({
      message: { ...message },
      availableAtMs: Date.now() + Math.max(0, options?.delayMs ?? 0),
    });
    this.#sentRecords.push(record);
    if (options?.idempotencyKey) {
      this.#idempotentMessageIds.set(options.idempotencyKey, messageId);
    }
    const hold = this.#sendHolds.shift();
    if (hold) {
      hold.entered();
      await hold.release;
    }
    return { messageId };
  }

  /** Deliver the next payload immediately when a test controls the clock. */
  takeMessage(): ConversationQueueMessage {
    const entry = this.#queuedMessages.shift();
    if (!entry) {
      throw new Error("Expected queued conversation work payload");
    }
    return entry.message;
  }

  /** Deliver the next payload for one Conversation and keep the others queued. */
  takeMessageFor(conversationId: string): ConversationQueueMessage {
    const index = this.#queuedMessages.findIndex(
      (entry) => entry.message.conversationId === conversationId,
    );
    if (index === -1) {
      throw new Error(
        `Expected queued conversation work for ${conversationId}`,
      );
    }
    return this.#queuedMessages.splice(index, 1)[0]!.message;
  }

  /** Honor queue delays when running evals against the real clock. */
  async takeReadyMessage(
    signal?: AbortSignal,
  ): Promise<ConversationQueueMessage> {
    const entry = this.#queuedMessages.shift();
    if (!entry) {
      throw new Error("Expected queued conversation work payload");
    }
    const waitMs = entry.availableAtMs - Date.now();
    if (waitMs > 0) await delay(waitMs, undefined, { signal });
    return entry.message;
  }
}

/** Create a durable queue adapter for component and integration tests. */
export function createConversationWorkQueueTestAdapter(): ConversationWorkQueueTestAdapter {
  return new ConversationWorkQueueTestAdapter();
}

/** Observe whether one conversation's mutation lock is currently held. */
export function observeConversationMutationLock(args: {
  conversationId: string;
  state: StateAdapter;
}): { isHeld: () => boolean; state: StateAdapter } {
  const mutationLockKey = `junior:conversation:v2:mutation:${args.conversationId}`;
  const locks = new WeakSet<Lock>();
  let held = false;
  return {
    isHeld: () => held,
    state: new Proxy(args.state, {
      get(target, prop) {
        if (prop === "acquireLock") {
          return async (key: string, ttlMs: number) => {
            const lock = await target.acquireLock(key, ttlMs);
            if (lock && key === mutationLockKey) {
              locks.add(lock);
              held = true;
            }
            return lock;
          };
        }
        if (prop === "releaseLock") {
          return async (lock: Lock) => {
            try {
              return await target.releaseLock(lock);
            } finally {
              if (locks.delete(lock)) {
                held = false;
              }
            }
          };
        }
        const value = readProxyProperty(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  };
}

/** Acquire the conversation mutation lock through the shared test fixture. */
export async function acquireConversationMutationLock(args: {
  conversationId: string;
  state: StateAdapter;
  ttlMs?: number;
}): Promise<Lock | null> {
  return await args.state.acquireLock(
    `junior:conversation:v2:mutation:${args.conversationId}`,
    args.ttlMs ?? 10_000,
  );
}

/** Build a durable mailbox record for component-level conversation work tests. */
export function inboundMessage(
  inboundMessageId: string,
  overrides: Partial<InboundMessage> = {},
): InboundMessage {
  return {
    conversationId: CONVERSATION_ID,
    inboundMessageId,
    destination: SLACK_DESTINATION,
    delivery: "interrupt",
    source: "slack",
    createdAtMs: 1_000,
    receivedAtMs: 1_100,
    input: {
      text: `message ${inboundMessageId}`,
      authorId: "U123",
    },
    ...overrides,
  };
}

/** Build a durable queue payload for the default Slack conversation fixture. */
export function conversationQueueMessage(
  overrides: Partial<ConversationQueueMessage> = {},
): ConversationQueueMessage {
  return {
    schemaVersion: 2,
    conversationId: CONVERSATION_ID,
    ...overrides,
  };
}

/** Delay the global work index lock once so retry behavior is observable. */
export function delayIndexLockOnce(state: StateAdapter): StateAdapter {
  let blocked = false;
  const indexLockKey = `${CONVERSATION_BY_ACTIVITY_INDEX_KEY}:lock`;
  return new Proxy(state, {
    get(target, prop) {
      if (prop === "acquireLock") {
        return async (key: string, ttlMs: number) => {
          if (!blocked && key === indexLockKey) {
            blocked = true;
            return null;
          }
          return target.acquireLock(key, ttlMs);
        };
      }
      const value = readProxyProperty(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Delay one conversation's mutation lock until the fake clock reaches a point. */
export function delayMutationLockUntil(args: {
  conversationId: string;
  readyAtMs: number;
  state: StateAdapter;
}): StateAdapter {
  const mutationLockKey = `junior:conversation:v2:mutation:${args.conversationId}`;
  return new Proxy(args.state, {
    get(target, prop) {
      if (prop === "acquireLock") {
        return async (key: string, ttlMs: number) => {
          if (key === mutationLockKey && Date.now() < args.readyAtMs) {
            return null;
          }
          return target.acquireLock(key, ttlMs);
        };
      }
      const value = readProxyProperty(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Build a signed Slack JSON webhook request for Slack ingress tests. */
export function slackWebhookRequest(body: unknown): Request {
  return createSlackWebhookTestClient({
    signingSecret: SLACK_SIGNING_SECRET,
  }).event(body);
}

/** Build the canonical Slack envelope with durable ingress test defaults. */
export function slackEnvelope(input: {
  channel?: string;
  eventType?: "app_mention" | "message";
  text?: string;
  threadTs?: string | undefined;
  ts?: string;
  user?: string;
}) {
  return slackEventsApiEnvelope({
    ...input,
    channel: input.channel ?? "C123",
    ts: input.ts ?? "1712345.0001",
    user: input.user ?? "U123",
    text: input.text ?? `<@${SLACK_BOT_USER_ID}> hello`,
  });
}

/** Create a manually-resolved promise for coordinating async worker tests. */
export function deferred<T = void>(): {
  promise: Promise<T>;
  resolve(value: T): void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

/** Run Slack webhook ingress and flush every scheduled waitUntil task. */
export async function handleSlackWebhookAndFlush(
  args: Omit<Parameters<typeof handleSlackWebhook>[0], "waitUntil">,
): Promise<Response> {
  const waitUntil = createWaitUntilCollector();
  const response = await handleSlackWebhook({
    ...args,
    waitUntil: waitUntil.fn,
  });
  await waitUntil.flush();
  return response;
}

/** Create a Slack adapter that shares the signed-request fixture credentials. */
export function createSlackAdapterFixture() {
  return createJuniorSlackAdapter({
    botToken: "slack-bot-fixture",
    botUserId: SLACK_BOT_USER_ID,
    signingSecret: SLACK_SIGNING_SECRET,
  });
}

/** Provide no-op Slack runtime handlers when tests only care about ingress. */
export function createNoopSlackWebhookRuntime() {
  return {
    handleAssistantContextChanged: async () => {},
    handleAssistantThreadStarted: async () => {},
    handleNewMention: async () => {},
    handleSubscribedMessage: async () => {},
  };
}

export const THREAD_TS = "1712345.0001";

export type ModelStreamStep =
  | string
  | { tool: string; args?: Record<string, JsonValue> }
  | (() => Promise<ReturnType<typeof fauxAssistantMessage>>);

function buildStreamResponses(steps: ModelStreamStep[]) {
  return steps.map((step) => {
    if (typeof step === "function") {
      return step;
    }
    if (typeof step === "string") {
      return fauxAssistantMessage(step);
    }
    return fauxAssistantMessage([fauxToolCall(step.tool, step.args ?? {})], {
      stopReason: "toolUse",
    });
  });
}

/** Model stream that returns one completed assistant reply per call. */
export function streamReplies(...texts: string[]): AgentRequestStreamFn {
  const faux = createFauxCore({ api: "test", provider: "test" });
  const built = buildStreamResponses(texts);
  if (built.length === 0) {
    throw new Error("streamReplies requires at least one reply");
  }
  faux.setResponses(built);
  return fauxRequestStream(faux.stream);
}

/**
 * Queue model steps and repeat the last reply for resume / follow-up model
 * calls in the same agent run. Fake only generation; tools still run for real.
 */
export function streamScript(
  ...steps: ModelStreamStep[]
): AgentRequestStreamFn {
  const faux = createFauxCore({ api: "test", provider: "test" });
  const built = buildStreamResponses(steps);
  const last = built.at(-1);
  if (!last) {
    throw new Error("streamScript requires at least one step");
  }
  faux.setResponses([...built, ...Array.from({ length: 12 }, () => last)]);
  return fauxRequestStream(faux.stream);
}

export type ConversationWorkSlackHarness = {
  agentRunner: AgentRunner;
  state: StateAdapter;
  wakes: ConversationWorkQueueTestAdapter;
  replies: () => string[];
  next: (
    requestStartedAtMs?: number,
  ) => Promise<Awaited<ReturnType<typeof processConversationQueueMessage>>>;
  drain: () => Promise<void>;
  send: (input?: {
    eventType?: "app_mention" | "message";
    text?: string;
    threadTs?: string;
    ts?: string;
    user?: string;
  }) => Promise<Response>;
  /** Press Slack's native stop button in a thread. */
  sendSessionStop: (input: {
    eventTs: string;
    threadTs: string;
    user?: string;
  }) => Promise<Response>;
};

/**
 * Compose production conversation work once for one test. `process` runs one
 * queue wake through the production worker, as the Vercel queue callback does.
 * Pass `services` only to fake a model boundary that the work does not own.
 */
export async function createConversationWorkHarness(
  app: AppContext,
  agentRunner: AgentRunner,
  options: { services?: JuniorRuntimeServiceOverrides } = {},
) {
  const state = app.state;
  await state.connect();
  const queue = createConversationWorkQueueTestAdapter();
  const adapter = createSlackAdapterFixture();
  const conversationStore = app.stores.conversations;
  let killNextRun: ((run: AgentRun) => Promise<void>) | undefined;
  const work = createConversationWork({
    app: app,
    agentRunner: {
      run: async (run) => {
        const kill = killNextRun;
        if (!kill) return await agentRunner.run(run);
        killNextRun = undefined;
        await kill(run);
        // A dead process never returns.
        return await new Promise<never>(() => {});
      },
    },
    conversationStore,
    getSlackAdapter: () => adapter,
    queue,
    sendPluginTask: createVercelPluginTaskSender(app),
    ...(options.services ? { services: options.services } : undefined),
  });
  const process = async (
    message: ConversationQueueMessage,
    processOptions: { softYieldAfterMs?: number } = {},
  ) =>
    await processConversationQueueMessage(app, message, {
      beforeWorkStops: work.beforeWorkStops,
      conversationStore,
      queue,
      run: work.run,
      ...processOptions,
    });
  return {
    adapter,
    process,
    /**
     * Injected fault: run one wake in a host request that has only
     * `remainingMs` left, as when the worker ran other work first. Returns
     * the worker result and when the host stops that request.
     */
    processNearRequestDeadline: async (
      message: ConversationQueueMessage,
      remainingMs: number,
    ) => {
      const budgetMs = runWithNewTurnRequestDeadline(app, () => {
        const request = getTurnRequestDeadline()!;
        return request.deadlineAtMs - request.startedAtMs;
      });
      return await runWithNewTurnRequestDeadline(
        app,
        async () => ({
          requestDeadlineAtMs: getTurnRequestDeadline()!.deadlineAtMs,
          result: await process(message),
        }),
        Date.now() - budgetMs + remainingMs,
      );
    },
    /**
     * Injected fault: kill the worker process while the agent runs, as a
     * function timeout, OOM, or deploy does. The worker keeps its lease, runs
     * no failure path, and never checks in again. Fake `setInterval` first,
     * so no timer of the dead worker fires. With `afterInputSaved`, the run
     * first saves its input as its last boundary, as the agent does before
     * its first model call.
     */
    killWorker: async (
      message: ConversationQueueMessage,
      killOptions: { afterInputSaved?: boolean } = {},
    ) => {
      if (!vi.isFakeTimers()) {
        throw new Error("killWorker needs fake setInterval");
      }
      const killed = new Promise<void>((resolve) => {
        killNextRun = async (run) => {
          if (killOptions.afterInputSaved) {
            await saveTurnCheckpoint(app, {
              actor: run.actor,
              conversationId: run.conversationId,
              messages: [
                {
                  role: "user",
                  content: [{ type: "text", text: run.instruction.text }],
                  timestamp: Date.now(),
                },
              ],
              mode: "running",
              sliceId: 1,
              source: run.source!,
              turnId: run.turnId,
            });
          }
          resolve();
        };
      });
      const processed = process(message);
      await Promise.race([
        killed,
        processed.then((result) => {
          throw new Error(
            `Worker ended before the agent ran: ${JSON.stringify(result)}`,
          );
        }),
      ]);
    },
    queue,
    run: work.run,
    runtime: work.runtime,
    state,
  };
}

/**
 * Let every held lease expire, then run the production heartbeat. Use it after
 * `killWorker` to recover the dead worker's work.
 */
export async function runHeartbeatAfterLeasesExpire(
  app: AppContext,
  queue: ConversationWorkQueue,
): Promise<void> {
  vi.setSystemTime(Date.now() + CONVERSATION_WORK_LEASE_TTL_MS + 1);
  await runTestHeartbeat(app, queue, Date.now());
}

/** Run the production heartbeat with every allowed domain and one queue. */
export async function runTestHeartbeat(
  app: AppContext,
  queue: ConversationWorkQueue,
  nowMs: number,
  sendPluginTask: SendPluginTask = createVercelPluginTaskSender(app),
): Promise<void> {
  await runHeartbeat({
    app: app,
    sendPluginTask,
    conversationWorkQueue: queue,
    dispatchForIdentity: createIdentityDispatcher(app, {
      conversationWorkQueue: () => queue,
    }),
    events: createEventAppPublisher(app, {
      conversationWork: () => ({ queue }),
    }),
    nowMs,
  });
}

/**
 * Run the production heartbeat and return the event search runs that it
 * queued. Other plugin tasks that it queues are dropped.
 */
export async function queueEventSearchRuns(
  app: AppContext,
  queue: ConversationWorkQueue = createConversationWorkQueueTestAdapter(),
): Promise<PluginTaskQueueMessage[]> {
  const runs: PluginTaskQueueMessage[] = [];
  await runTestHeartbeat(app, queue, Date.now(), async (message) => {
    if (message.plugin === EVENT_SEARCH_REGISTRATION_NAME) runs.push(message);
  });
  return runs;
}

/** Deliver one plugin task, as the plugin task queue does. */
export async function deliverPluginTask(
  app: AppContext,
  message: PluginTaskQueueMessage,
  queue: ConversationWorkQueue = createConversationWorkQueueTestAdapter(),
): Promise<void> {
  await processPluginTask(message, {
    app,
    events: createEventAppPublisher(app, {
      conversationWork: () => ({ queue }),
    }),
    sendPluginTask: createVercelPluginTaskSender(app),
  });
}

/**
 * Run the production heartbeat, then deliver each event search run that it
 * queued. A run that throws rejects.
 */
export async function runEventSearchHeartbeat(
  app: AppContext,
  queue: ConversationWorkQueue = createConversationWorkQueueTestAdapter(),
): Promise<void> {
  for (const message of await queueEventSearchRuns(app, queue)) {
    await deliverPluginTask(app, message, queue);
  }
}

/**
 * Compose the production Slack ingress → durable queue → worker → agent path.
 * Fake only model generation at the executeAgentRun stream boundary and Slack
 * HTTP at the adapter boundary.
 */
export async function createConversationWorkSlackHarness(
  app: AppContext,
  options: {
    agentRunner?: AgentRunner;
    modelStream?: AgentRequestStreamFn;
  } = {},
): Promise<ConversationWorkSlackHarness> {
  const modelStream = options.modelStream ?? streamReplies("Deploy checked.");
  const agentRunner: AgentRunner = options.agentRunner ?? {
    run: async (request) => await executeAgentRun(app, request, modelStream),
  };
  const work = await createConversationWorkHarness(app, agentRunner, {
    services: {
      agentRunner,
      subscribedReplyPolicy: {
        completeDecision: async () => ({
          answers: { route: { choice: "stay_quiet" } },
        }),
      },
      visionContext: {
        listSlackThreadReplies: async () => [],
      },
    },
  });
  const { adapter, state } = work;
  const wakes = work.queue;

  const services = {
    app: app,
    getSlackAdapter: () => adapter,
    queue: wakes,
    runtime: work.runtime,
    state,
  };

  return {
    agentRunner,
    state,
    wakes,
    replies: () =>
      slackApiOutbox
        .messages()
        .map((call) => call.params["text"])
        .filter((text): text is string => typeof text === "string"),
    next: async (requestStartedAtMs?: number) => {
      const process = async () => await work.process(wakes.takeMessage());
      return requestStartedAtMs === undefined
        ? await process()
        : await runWithTurnRequestDeadline(
            services.app,
            process,
            requestStartedAtMs,
          );
    },
    drain: async () => {
      for (let i = 0; i < 12 && wakes.hasQueuedMessages(); i += 1) {
        await work.process(wakes.takeMessage());
      }
      if (wakes.hasQueuedMessages()) {
        throw new Error("queue still has work after drain");
      }
    },
    send: async (input = {}) =>
      await handleSlackWebhookAndFlush({
        request: slackWebhookRequest(
          slackEnvelope({
            text: `<@${SLACK_BOT_USER_ID}> inspect the deploy`,
            ...input,
          }),
        ),
        services,
      }),
    sendSessionStop: async (input) =>
      await handleSlackWebhookAndFlush({
        request: slackWebhookRequest({
          type: "event_callback",
          team_id: "T123",
          event_id: `Ev_SESSION_STOP_${input.eventTs}`,
          event: {
            type: "agent_session_stopped",
            channel: "C123",
            event_ts: input.eventTs,
            streaming_message_ts: [],
            thread_ts: input.threadTs,
            user: input.user ?? "U123",
          },
        }),
        services,
      }),
  };
}
