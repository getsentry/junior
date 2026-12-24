import { engineQueue } from "@/core/engine-context";
import { recordThreadInputsTaken } from "@/threads/sql/input-messages";
import { recordThreadTurnsChanged } from "@/threads/sql/stored-status";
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
import { instructionProvenanceFor } from "@/chat/provenance";
import { migrateSchema } from "@/threads/sql/migrations";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { projectThreadEvents } from "@/threads/pi-messages";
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
  type HostEngineContext,
} from "@/turn-records/scheduling";
import { turnEndRecorder } from "@/turn-steps/engine-context";
import { engineTracer } from "@/turn-records/tracer";

export const THREAD_ID = "slack:C123:1718123456.000000";
export const LEASE_MS = 300_000;
export const MAX_ATTEMPTS = 4;
export const MODEL: ModelSettings = {
  id: "anthropic/claude-opus-5.5",
  reasoning: "none",
  recordContent: false,
  refusalFallbackId: null,
};

export const PLACE_EVERY_INPUT: PlacementRules = {
  decide: async (_threadId, inputs) => ({
    decisions: new Map(
      inputs.map((input) => [input.inputId, { kind: "place", rank: 0 }]),
    ),
  }),
  committed: async () => {},
  endsWait: () => false,
};

export const MOVE_EVERY_INPUT = {
  canMove: () => true,
  keepWaiting: () => false,
};

export type Step = Partial<
  Omit<AdvanceTurnOptions, "maxAttempts" | "maxModelAttempts" | "tools">
> & {
  client?: ModelClient;
  tools?: ToolDefinition[] | TestToolsBuilder;
};

export type TestToolsBuilder = (
  ...args: Parameters<TurnToolsBuilder>
) => Promise<Omit<StepTools, "client">>;

export function withStepClient(builder: TestToolsBuilder): TurnToolsBuilder {
  return async (turn, inputs, wake, client, sandboxes) => ({
    ...(await builder(turn, inputs, wake, client, sandboxes)),
    client,
  });
}

export type TurnEngine = {
  fixture: LocalJuniorSqlFixture;
  queue: InProcessQueue;
  engineCtx: HostEngineContext;
  turnId: string;
  advance: (step: Step, leaseMs?: number) => Promise<void>;
  wake: (step: Step, leaseMs?: number) => Promise<WakeOutcome>;
  readTurn: () => Promise<typeof juniorTurns.$inferSelect>;
  loadHistory: () => ReturnType<typeof loadMessages>;
  addTestInput: (
    text: string,
    destination?: Destination | null,
  ) => Promise<string>;
  sentWakes: () => number;
  turnEnds: TurnEndReport[];
  stepFacts: StepFacts[];
  close: () => Promise<void>;
};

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
    .values(buildJuniorSqlThread({ threadId: THREAD_ID }));
  const turnId: string = randomUUID();
  await fixture.sql.db().insert(juniorTurns).values({
    id: turnId,
    threadId: THREAD_ID,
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
    recordTurnsChanged: recordThreadTurnsChanged,
    recordInputsTaken: recordThreadInputsTaken,
    reportTurnEnded: async (report) => {
      turnEnds.push(report);
    },
  };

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
        threadId: THREAD_ID,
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
      { threadId: THREAD_ID },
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

function inputMessage(input: UnreadInput): InputPrompt {
  return {
    message: {
      role: "user",
      content: [{ type: "text", text: String(input.payload["text"]) }],
    },
    provenance: instructionProvenanceFor(ACTOR),
  };
}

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

export function storedReply(reply: AssistantMessage) {
  return expect.objectContaining({
    role: "assistant",
    content: reply.content,
    stopReason: reply.stopReason,
  });
}

export function userText(text: unknown) {
  return expect.objectContaining({
    role: "user",
    content: [{ type: "text", text }],
  });
}

export function testInputs() {
  return inputs({ format: inputMessage });
}

export function testPrompt(
  messages: Fragment<FragmentMessage | FragmentMessage[]>[] = [testInputs()],
): PromptLayout {
  return definePromptLayout({
    systemPrompt: [{ name: "identity", text: "You are Junior." }],
    messages,
  });
}

export function promptForEveryTurn(
  layout: PromptLayout,
): () => Promise<PromptLayout> {
  return () => Promise.resolve(layout);
}

export function staticTools(tools: ToolDefinition[]): TestToolsBuilder {
  return () =>
    Promise.resolve({
      definitions: tools,
      onSilentEnd: () => Promise.resolve([]),
      beforeRequest: () => Promise.resolve(),
      afterReply: () => Promise.resolve([]),
      close: () => {},
    });
}

export function stepWith(
  app: AppContext,
  replies: Array<AssistantMessage | ModelRule>,
  tools: ToolDefinition[] = [],
): { client: ModelClient; tools: ToolDefinition[] } {
  return { client: replyingClient(app, replies), tools };
}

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

export function sendCallReply(): AssistantMessage {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name: "send", arguments: {}, id: "call-1" }],
  });
}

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

export function signInCallReply(
  id = "call-1",
  reason?: string,
): AssistantMessage {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name: "signIn", arguments: reason ? { reason } : {}, id }],
  });
}
