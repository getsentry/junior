import { type AppContext } from "@/app/context";
import { randomUUID } from "node:crypto";
import { createSlackSource, createWebSource } from "@sentry/junior-plugin-api";
import { spawnChildAgent } from "@/chat/child-agents/create";
import { bindSpawnAgent } from "@/chat/child-agents/spawn";
import { assertRunConsistency, type AgentRun } from "@/chat/agent/types";
import {
  completedAgentRun,
  type AgentRunOutcome,
} from "@/chat/runtime/agent-run-outcome";
import { buildTurnResult } from "@/chat/services/turn-result";
import type { PiMessage } from "@/core/model/pi-messages";
import type { TurnAnswer } from "@/chat/turn-answer";
import { appendAndEnqueueWebMessage } from "@/threads/web-input";
import { openThreadProjection } from "@/threads/projection";
import { persistThreadStateById } from "@/chat/runtime/thread-state";
import { coerceThreadState } from "@/chat/state/thread";
import { buildDeterministicTurnId } from "@/chat/state/turn-id";
import {
  listTurnSummaries,
  saveTurnCheckpoint,
} from "@/chat/task-execution/checkpoint";
import {
  prepareSlackParentThread,
  slackDestination,
  slackSpawnInput,
  slackParentThreadId,
} from "./child-agents";
import { webTestActor } from "./thread";
import { createThreadWorkHarness } from "./thread-work";
import { createWebAuthorization } from "@/threads/web-authorization";
import type { ThreadPendingAuthState } from "@/chat/state/thread";

export async function createHarness(app: AppContext) {
  const { conversationStore, fixture } = await prepareSlackParentThread(app);
  const agentName = `researcher-${randomUUID().slice(0, 8)}`;
  const runs: AgentRun[] = [];
  const otherOpenTurns: string[] = [];
  let onRun: ((run: AgentRun) => Promise<AgentRunOutcome>) | undefined;
  const work = await createThreadWorkHarness(app, {
    run: async (run) => {
      const stored = await conversationStore.get({
        conversationId: run.conversationId,
      });
      assertRunConsistency(
        run,
        stored && {
          kind: stored.kind,
          hasParent: Boolean(stored.parentConversationId),
        },
      );
      runs.push(run);
      otherOpenTurns.push(
        ...(await listTurnSummaries(app, run.conversationId))
          .filter(
            (turn) =>
              turn.turnId !== run.turnId &&
              (turn.state === "paused" || turn.state === "running"),
          )
          .map((turn) => turn.turnId),
      );
      if (onRun) {
        return await onRun(run);
      }
      throw new Error("stop after reading the run");
    },
  });
  const process = async (conversationId: string) =>
    await work.process(work.queue.takeMessageFor(conversationId));
  return {
    agentName,
    close: async () => await fixture.close(),
    conversationStore,
    drain: async (conversationId: string) => {
      while (
        work.queue
          .queuedMessages()
          .some((message) => message.conversationId === conversationId)
      ) {
        await process(conversationId);
      }
    },
    processUntilRun: async (conversationId: string) => {
      const runCount = runs.length;
      while (
        runs.length === runCount &&
        work.queue
          .queuedMessages()
          .some((message) => message.conversationId === conversationId)
      ) {
        await process(conversationId);
      }
    },
    onRun: (fn: ((run: AgentRun) => Promise<AgentRunOutcome>) | undefined) => {
      onRun = fn;
    },
    otherOpenTurns,
    process,
    queue: work.queue,
    runs,
    state: work.state,
  };
}

export type Harness = Awaited<ReturnType<typeof createHarness>>;

export function runInputCheckpoint(run: AgentRun) {
  const history = run.history?.messages ?? [];
  return {
    actor: run.actor!,
    conversationId: run.conversationId,
    messages: [
      ...history,
      {
        role: "user" as const,
        content: [{ type: "text" as const, text: run.instruction.text }],
        timestamp: Date.now(),
      },
    ],
    sliceId: 1,
    source: run.source!,
    surface: run.surface,
    ...(run.instruction.provenance
      ? { trailingMessageProvenance: [run.instruction.provenance] }
      : undefined),
    turnId: run.turnId,
  };
}

export async function commitRunInput(
  app: AppContext,
  run: AgentRun,
): Promise<void> {
  await saveTurnCheckpoint(app, {
    ...runInputCheckpoint(run),
    mode: "running",
  });
  await run.durability?.onInputCommitted?.();
}

export async function yieldRun(
  app: AppContext,
  run: AgentRun,
): Promise<AgentRunOutcome> {
  const record = await saveTurnCheckpoint(app, {
    maxSlicesPerTurn: app.config.bot.maxSlicesPerTurn,
    ...runInputCheckpoint(run),
    mode: "paused",
    reason: "yield",
  });
  if (!record) {
    throw new Error(`Turn ${run.turnId} saved no yield checkpoint`);
  }
  return {
    reason: "yield",
    resumeVersion: record.version,
    status: "suspended",
  };
}

export async function finishRun(
  app: AppContext,
  run: AgentRun,
  answer: TurnAnswer | { finalText: string } = { noReply: {} },
  assistantText?: string,
): Promise<AgentRunOutcome> {
  const input = runInputCheckpoint(run);
  await saveTurnCheckpoint(app, { ...input, mode: "running" });
  await run.durability?.onInputCommitted?.();
  await saveTurnCheckpoint(app, { ...input, mode: "completed" });
  const ending =
    "finalText" in answer
      ? {
          newMessages: [
            {
              role: "assistant",
              content: [{ type: "text", text: answer.finalText }],
              stopReason: "stop",
              timestamp: Date.now(),
            },
          ],
        }
      : { answer, newMessages: [] };
  const piMessages =
    assistantText === undefined
      ? undefined
      : [
          ...input.messages,
          {
            role: "assistant",
            content: [{ type: "text", text: assistantText }],
            stopReason: "stop",
            timestamp: Date.now(),
          } as PiMessage,
        ];
  return completedAgentRun(
    buildTurnResult({
      ...ending,
      generatedFileCount: 0,
      modelId: "test-model",
      piMessages,
      reasoningLevel: "medium",
      shouldTrace: false,
      toolCalls: [],
      userInput: run.instruction.text,
    }),
  );
}

export async function startThread(
  app: AppContext,
  harness: Harness,
  idempotencyKey: string,
  input: { kind?: "task" | "thread"; parentConversationId?: string } = {},
) {
  const created = await spawnChildAgent(
    app,
    {
      ...slackSpawnInput,
      kind: "thread",
      ...input,
      agentName: harness.agentName,
      idempotencyKey: `${idempotencyKey}:${harness.agentName}`,
      parentToolCallId: idempotencyKey,
      parentTurnId: idempotencyKey,
    },
    {
      conversationStore: harness.conversationStore,
      queue: harness.queue,
      state: harness.state,
    },
  );
  return created.childConversationId;
}

export async function startFinishedThread(
  app: AppContext,
  harness: Harness,
  idempotencyKey = "thread-spawn",
): Promise<string> {
  const slackThreadId = await startThread(app, harness, idempotencyKey);
  harness.onRun((run) => finishRun(app, run));
  await harness.drain(slackThreadId);
  harness.onRun(undefined);
  return slackThreadId;
}

export function slackParentRun(overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    actor: slackSpawnInput.actor,
    conversationId: slackParentThreadId,
    destination: slackDestination,
    instruction: { text: "Coordinate the work." },
    source: createSlackSource({
      channelId: "C123",
      teamId: "T123",
      threadTs: "1712345.0001",
      visibility: "public",
    }),
    turnId: "parent-turn",
    ...overrides,
  };
}

export async function spawnThread(
  app: AppContext,
  harness: Harness,
  toolCallId: string,
) {
  const { childConversationId } = await bindSpawnAgent(app, slackParentRun(), {
    maxAgentDepth: app.config.bot.maxAgentDepth,
    conversationStore: harness.conversationStore,
    queue: harness.queue,
    state: harness.state,
  })!(
    { kind: "thread", name: harness.agentName, task: "Check the deploy." },
    { toolCallId },
  );
  return childConversationId;
}

export async function sendPersonMessage(
  app: AppContext,
  harness: Harness,
  conversationId: string,
  idempotencyKey: string,
) {
  return await appendAndEnqueueWebMessage(
    app,
    {
      actor: webTestActor,
      conversationId,
      idempotencyKey,
      message: "What did you find?",
    },
    {
      conversationStore: harness.conversationStore,
      queue: harness.queue,
      state: harness.state,
    },
  );
}

async function savePersonMessage(
  app: AppContext,
  slackThreadId: string,
  messageId: string | undefined,
  createdAtMs: number,
  pendingAuth?: ThreadPendingAuthState,
) {
  const conversation = coerceThreadState({});
  await persistThreadStateById(app, slackThreadId, {
    conversation: {
      ...conversation,
      processing: { ...conversation.processing, pendingAuth },
      messages: messageId
        ? [
            {
              author: { userName: webTestActor.userName },
              createdAtMs,
              id: messageId,
              meta: { explicitMention: true, source: "web" },
              role: "user",
              text: "What did you find?",
            },
          ]
        : [],
    },
  });
}

export const personPausedPrompt = [
  {
    role: "user" as const,
    content: [{ type: "text" as const, text: "What did you find?" }],
    timestamp: 1,
  },
];

export async function savePersonTurn(
  app: AppContext,
  slackThreadId: string,
  mode: "auth" | "running" | "yield" = "auth",
  options: { signInPrompt?: boolean; withoutMessage?: boolean } = {},
) {
  const messageId = "api-msg_person-paused";
  const turnId = buildDeterministicTurnId(messageId);
  await savePersonMessage(
    app,
    slackThreadId,
    options.withoutMessage ? undefined : messageId,
    1,
    options.signInPrompt
      ? {
          actorId: webTestActor.userId,
          kind: "plugin",
          linkSentAtMs: 1,
          provider: "github",
          sessionId: turnId,
        }
      : undefined,
  );
  if (options.signInPrompt) {
    await createWebAuthorization(app, {
      actorId: webTestActor.userId,
      conversationId: slackThreadId,
    }).deliver({
      authorizationUrl: "https://github.example/authorize",
      completionText: "Signed in to GitHub.",
      label: "GitHub",
      expiresInMs: 60_000,
    });
  }
  const history = (
    await openThreadProjection(app, {
      conversationId: slackThreadId,
    })
  ).messages;
  const turn = {
    conversationId: slackThreadId,
    turnId,
    sliceId: 1,
    messages: [...history, ...personPausedPrompt],
    destination: slackDestination,
    source: createWebSource(slackThreadId, "public"),
    actor: webTestActor,
    surface: "api" as const,
  };
  await saveTurnCheckpoint(
    app,
    mode === "running"
      ? { ...turn, mode }
      : {
          ...turn,
          maxSlicesPerTurn: app.config.bot.maxSlicesPerTurn,
          mode: "paused",
          reason: mode,
        },
  );
  return turnId;
}
