// The harness of the Turn engine integration tests: one Conversation with one
// queued Turn, an in-process queue that holds the messages core sends, and
// the AI emulator for the model requests. Each test gets its own queue, so
// tests read its messages instead of a worker's. A test runs one step at a
// time, as one pass of a wake's loop, or a whole wake.
import { engineQueue } from "@/core/engine-context";
import { type AppContext } from "@/app/context";
import { randomUUID } from "node:crypto";
import {
  exactDestinationKey,
  type Destination,
} from "@sentry/junior-plugin-api";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { eq } from "drizzle-orm";
import { expect } from "vitest";
import * as z from "zod";
import { instructionProvenanceFor } from "@/threads/provenance";
import { migrateSchema } from "@/threads/sql/migrations";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { projectThreadEvents } from "@/chat/pi/thread-events";
import type { TurnEndReport } from "@/core/turn/end-report";
import type { StepFacts } from "@/core/turn/step";
import type { ModelClient, ModelSettings } from "@/core/model/client";
import {
  definePromptLayout,
  inputs,
  type Fragment,
  type FragmentMessage,
  type InputPrompt,
  type PromptLayout,
} from "@/core/prompt/layout";
import type { StepTools, ToolDefinition } from "@/core/tool";
import type { TurnToolsBuilder } from "@/turn-steps/consumer";
import { createWakeSandboxes } from "@/turn-steps/wake-sandboxes";
import {
  advanceThread,
  runNextStep,
  STEP_DEADLINE_BUFFER_MS,
  type AdvanceTurnOptions,
  type WakeOutcome,
} from "@/core/turn/advance";
import type { UnreadInput } from "@/core/turn/inbox";
import type { PlacementRules } from "@/core/turn/place";
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { readEventCursor } from "@/thread-events/store";
import {
  juniorThreads,
  juniorIdentities,
  juniorTurnInbox,
  juniorTurns,
} from "@/db/schema";
import {
  buildJuniorSqlThread,
  createConfiguredJuniorSqlFixture,
  createJuniorSqlFixture,
  type LocalJuniorSqlFixture,
} from "./sql";
import {
  emulatedModelClient,
  replyRule,
  setModelRules,
  type ModelRule,
} from "./ai-emulator";
import { createInProcessQueue, type InProcessQueue } from "./in-process-queue";
import { createAssistantMessage } from "./model-stream";
import { ACTOR } from "./turn-harness";
import {
  engineLogger,
  turnEndRecorder,
  type HostEngineContext,
} from "@/turn-steps/engine-context";
import { engineTracer } from "@/turn-steps/tracer";

export const THREAD_ID = "slack:C123:1718123456.000000";
// The default function duration, so one wake has the time for several steps.
export const LEASE_MS = 300_000;
export const MAX_ATTEMPTS = 4;
export const MODEL: ModelSettings = {
  id: "anthropic/claude-opus-5.5",
  reasoning: "none",
  recordContent: false,
  refusalFallbackId: null,
};

/** Placement rules that place every waiting input at once. */
export const PLACE_EVERY_INPUT: PlacementRules = {
  decide: async (_conversationId, inputs) => ({
    decisions: new Map(
      inputs.map((input) => [input.inputId, { kind: "place", rank: 0 }]),
    ),
  }),
  committed: async () => {},
  endsWait: () => false,
};

/** Stop rules that move every input sent after the stop and keep none. */
export const MOVE_EVERY_INPUT = {
  canMove: () => true,
  keepWaiting: () => false,
};

/**
 * What a test step runs with: the placement rules, the model client, the
 * prompt layout picker, the model settings and the tools. Each one that a
 * test leaves out has a default: `PLACE_EVERY_INPUT`, no model reply,
 * `testPrompt()` for every Turn, `MODEL` and no tools.
 */
export type Step = Partial<
  Omit<AdvanceTurnOptions, "maxAttempts" | "maxModelAttempts" | "tools">
> & {
  /** The model client of every step's tools. */
  client?: ModelClient;
  /** The same tools for every step, or the builder that gives each step's. */
  tools?: ToolDefinition[] | TestToolsBuilder;
};

/**
 * A test's builder of step tools. It gets the step's model client, and
 * `withStepClient` adds the client to the tools that it gives.
 */
export type TestToolsBuilder = (
  ...args: Parameters<TurnToolsBuilder>
) => Promise<Omit<StepTools, "client">>;

/** `builder`'s tools, with the model client that the step gets. */
export function withStepClient(builder: TestToolsBuilder): TurnToolsBuilder {
  return async (turn, inputs, wake, client, sandboxes) => ({
    ...(await builder(turn, inputs, wake, client, sandboxes)),
    client,
  });
}

/** The Conversation, its Turn, and the queue of one test. */
export type TurnEngine = {
  fixture: LocalJuniorSqlFixture;
  /** The queue that core sends to. Nothing is delivered until a test asks. */
  queue: InProcessQueue;
  /** The context that core runs with: the test database and its queue. */
  engineCtx: HostEngineContext;
  turnId: string;
  /** Runs one step of the Conversation's open Turn, as each wake pass does. */
  advance: (step: Step, leaseMs?: number) => Promise<void>;
  /** Runs one wake: the steps of the open Turn until it ends or waits. */
  wake: (step: Step, leaseMs?: number) => Promise<WakeOutcome>;
  readTurn: () => Promise<typeof juniorTurns.$inferSelect>;
  /** The Conversation history as the model reads it. */
  loadHistory: () => ReturnType<typeof loadMessages>;
  /** Adds an inbox row for the test's Turn, and returns its id. */
  /** Adds an input to the test's Turn. Its answer goes to `destination`. */
  addTestInput: (
    text: string,
    destination?: Destination | null,
  ) => Promise<string>;
  /** Counts the wakes sent. */
  sentWakes: () => number;
  /** The Turn ends that core reported, in report order. */
  turnEnds: TurnEndReport[];
  /** The step facts that core reported, in report order. */
  stepFacts: StepFacts[];
  close: () => Promise<void>;
};

/**
 * Starts the harness of one test. With `appDatabase`, it uses the app
 * context's database, for host code that reads the app's stores.
 */
export async function startTurnEngine(
  app: AppContext,
  { appDatabase = false }: { appDatabase?: boolean } = {},
): Promise<TurnEngine> {
  const fixture = appDatabase
    ? await appDatabaseFixture(app)
    : await createJuniorSqlFixture();
  await fixture.sql.db().insert(juniorIdentities).values({
    createdAt: new Date(),
    id: "identity:actor",
    kind: "user",
    provider: "slack",
    providerSubjectId: "U123",
    providerTenantId: "T123",
    updatedAt: new Date(),
  });
  await fixture.sql
    .db()
    .insert(juniorThreads)
    .values(buildJuniorSqlThread({ conversationId: THREAD_ID }));
  const turnId: string = randomUUID();
  await fixture.sql.db().insert(juniorTurns).values({
    id: turnId,
    conversationId: THREAD_ID,
    state: "queued",
    priority: 0,
  });

  const queue = createInProcessQueue();
  const turnEnds: TurnEndReport[] = [];
  const stepFacts: StepFacts[] = [];
  const engineCtx: HostEngineContext = {
    executor: fixture.sql,
    queue: engineQueue(queue, TURN_WAKE_TOPIC),
    queueSecret: app.config.secrets.juniorSecret,
    state: app.state,
    log: engineLogger,
    tracer: engineTracer,
    owner: "worker-a",
    leaseMs: LEASE_MS,
    recordTurnEnd: turnEndRecorder(app),
    reportTurnEnded: async (report) => {
      turnEnds.push(report);
    },
  };

  // No consumer takes wakes, so each one that was sent is pending.
  function sentWakes(): number {
    return queue.pending(TURN_WAKE_TOPIC).length;
  }

  async function readTurn() {
    const [turn] = await fixture.sql
      .db()
      .select()
      .from(juniorTurns)
      .where(eq(juniorTurns.id, turnId));
    return turn!;
  }

  async function addTestInput(
    text: string,
    destination: Destination | null = null,
  ) {
    const inputId = randomUUID();
    await fixture.sql
      .db()
      .insert(juniorTurnInbox)
      .values({
        id: inputId,
        conversationId: THREAD_ID,
        turnId,
        delivery: "defer",
        actorIdentityId: "identity:actor",
        groupKey: "group:actor",
        source: {
          kind: "slack",
          teamId: "T123",
          channelId: "C123",
          visibility: "public",
        },
        destination,
        destinationKey: destination ? exactDestinationKey(destination) : null,
        payload: { text },
        idempotencyKey: `slack-event:${inputId}`,
        sentAt: new Date(),
      });
    return inputId;
  }

  function options(step: Step): AdvanceTurnOptions {
    const client = step.client ?? replyingClient(app, []);
    const tools = withStepClient(
      typeof step.tools === "function"
        ? step.tools
        : staticTools(step.tools ?? []),
    );
    return {
      placement: step.placement ?? PLACE_EVERY_INPUT,
      prompt: step.prompt ?? promptForEveryTurn(testPrompt()),
      modelSettings: step.modelSettings ?? (() => Promise.resolve(MODEL)),
      historyOmissions: () => Promise.resolve(new Set()),
      // Each step here is its own wake, so its sandboxes close with it.
      tools: async (turn, inputs, wake) => {
        const sandboxes = createWakeSandboxes();
        const built = await tools(turn, inputs, wake, client, sandboxes);
        return {
          ...built,
          close: async () => {
            await built.close();
            sandboxes.close();
          },
        };
      },
      maxAttempts: MAX_ATTEMPTS,
      maxModelAttempts: MAX_ATTEMPTS,
      // The lease limits each call unless the step sets a shorter time.
      timeLimitMs: step.timeLimitMs ?? LEASE_MS,
      ...(step.captureFailure
        ? { captureFailure: step.captureFailure }
        : undefined),
      ...(step.traceSection ? { traceSection: step.traceSection } : undefined),
      ...(step.beforeModelCall
        ? { beforeModelCall: step.beforeModelCall }
        : undefined),
      reportStep: (facts) => stepFacts.push(facts),
    };
  }

  async function advance(step: Step, leaseMs = LEASE_MS) {
    // One step is its own wake.
    const { nextSeq } = await readEventCursor(fixture.sql, THREAD_ID);
    await runNextStep(
      engineCtx,
      THREAD_ID,
      {
        deadlineAtMs: Date.now() + leaseMs - STEP_DEADLINE_BUFFER_MS,
        startSeq: nextSeq,
      },
      options(step),
    );
  }

  function wake(step: Step, leaseMs = LEASE_MS) {
    return advanceThread(
      { ...engineCtx, leaseMs },
      { conversationId: THREAD_ID },
      options(step),
    );
  }

  return {
    fixture,
    queue,
    engineCtx,
    turnId,
    advance,
    wake,
    readTurn,
    loadHistory: () => loadMessages(app, fixture),
    addTestInput,
    sentWakes,
    turnEnds,
    stepFacts,
    close: () => fixture.close(),
  };
}

async function appDatabaseFixture(
  app: AppContext,
): Promise<LocalJuniorSqlFixture> {
  const fixture = createConfiguredJuniorSqlFixture(app);
  await migrateSchema(fixture.sql);
  return fixture;
}

const carriedTurnIdSchema = z.looseObject({ turnId: z.string() });

/** The Turn id that a Turn-ended message carries. */
export function messageTurnId(payload: unknown): string | undefined {
  const parsed = carriedTurnIdSchema.safeParse(payload);
  return parsed.success ? parsed.data.turnId : undefined;
}

async function loadMessages(app: AppContext, fixture: LocalJuniorSqlFixture) {
  const events = await createSqlThreadEventStore(
    fixture.sql,
    app.state,
  ).loadCurrentHistory(THREAD_ID);
  return projectThreadEvents(events).messages;
}

/** Formats an input as an instruction of the test Actor with its text. */
function inputMessage(input: UnreadInput): InputPrompt {
  return {
    message: {
      role: "user",
      content: [{ type: "text", text: String(input.payload["text"]) }],
    },
    provenance: instructionProvenanceFor(ACTOR),
  };
}

/**
 * A model client whose requests the emulator answers with the replies in
 * order, one per request. A reply is a model reply or an emulator rule, such
 * as a fault.
 */
function replyingClient(
  app: AppContext,
  replies: Array<AssistantMessage | ModelRule>,
): ModelClient {
  const client = emulatedModelClient(app);
  const rules = replies.map((reply) =>
    "role" in reply ? replyRule(reply) : reply,
  );
  return {
    complete: async (request, signal) => {
      const rule = rules.shift();
      if (!rule) {
        throw new Error("No model reply is left for this request");
      }
      await setModelRules([{ ...rule, times: 1 }]);
      return client.complete(request, signal);
    },
  };
}

/**
 * Matches the stored form of a reply that the emulator gave. The stored
 * reply also has the usage and ids of the emulator's response.
 */
export function storedReply(reply: AssistantMessage) {
  return expect.objectContaining({
    role: "assistant",
    content: reply.content,
    stopReason: reply.stopReason,
  });
}

/** Matches the stored form of an input with its text, or a text matcher. */
export function userText(text: unknown) {
  return expect.objectContaining({
    role: "user",
    content: [{ type: "text", text }],
  });
}

/** The test inputs fragment: each input as the test Actor's text. */
export function testInputs() {
  return inputs({ format: inputMessage });
}

/** The test layout: a short system prompt, and `messages` after the history. */
export function testPrompt(
  messages: Fragment<FragmentMessage | FragmentMessage[]>[] = [testInputs()],
): PromptLayout {
  return definePromptLayout({
    systemPrompt: [{ name: "identity", text: "You are Junior." }],
    messages,
  });
}

/** A prompt layout picker that gives `layout` for every Turn. */
export function promptForEveryTurn(
  layout: PromptLayout,
): () => Promise<PromptLayout> {
  return () => Promise.resolve(layout);
}

/** A tools builder that gives every step the same `tools`. */
export function staticTools(tools: ToolDefinition[]): TestToolsBuilder {
  return () =>
    Promise.resolve({
      definitions: tools,
      onSilentEnd: () => Promise.resolve([]),
      waitBeforeRequest: () => Promise.resolve(undefined),
      afterReply: () => Promise.resolve([]),
      close: () => {},
    });
}

/** A step whose model gives the replies in order, with `tools`. */
export function stepWith(
  app: AppContext,
  replies: Array<AssistantMessage | ModelRule>,
  tools: ToolDefinition[] = [],
): { client: ModelClient; tools: ToolDefinition[] } {
  return { client: replyingClient(app, replies), tools };
}

/** A tool that must not run twice, which records each call it runs. */
export function sendTool(executed: string[]): ToolDefinition {
  return {
    name: "send",
    description: "Sends a message.",
    parameters: { type: "object", properties: {} },
    replay: "never",
    execute: (_args, { callId }) => {
      executed.push(callId);
      return Promise.resolve({ content: [{ type: "text", text: "sent" }] });
    },
  };
}

/** A reply that calls `send` once, as `call-1`. */
export function sendCallReply(): AssistantMessage {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name: "send", arguments: {}, id: "call-1" }],
  });
}

/**
 * A test-only tool that asks the Turn to wait, as a sign-in tool would: on
 * the call's `reason`, else on `reason`, until `untilMs`, 10 minutes from the
 * call by default. `onCall` runs before the result, such as a sign-in that
 * lands before the commit.
 */
export function waitTool(
  reason: string,
  {
    untilMs = () => Date.now() + 10 * 60_000,
    onCall,
  }: { untilMs?: () => number; onCall?: () => Promise<unknown> } = {},
): ToolDefinition {
  return {
    name: "signIn",
    description: "Asks the person to sign in.",
    parameters: { type: "object", properties: { reason: { type: "string" } } },
    replay: "never",
    execute: async (args) => {
      await onCall?.();
      return {
        content: [{ type: "text", text: "Sign in to go on." }],
        waits: {
          reason: typeof args["reason"] === "string" ? args["reason"] : reason,
          untilMs: untilMs(),
        },
      };
    },
  };
}

/** A reply that calls `signIn` once, as `id`, on `reason` if set. */
export function signInCallReply(
  id = "call-1",
  reason?: string,
): AssistantMessage {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name: "signIn", arguments: reason ? { reason } : {}, id }],
  });
}
