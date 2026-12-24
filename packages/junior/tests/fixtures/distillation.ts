import { randomUUID } from "node:crypto";
import {
  createAssistantMessageEventStream,
  type Context,
  type Usage,
} from "@earendil-works/pi-ai";
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context";
import type { BaseContext } from "@/base-context";
import { estimateMessagesTokens } from "@/chat/pi/token-estimate";
import { contextProvenance, instructionProvenanceFor } from "@/chat/provenance";
import type { BackgroundCompactionMessage } from "@/chat/compaction/background-compaction-queue";
import type { AgentRequestStreamFn } from "@/chat/pi/agent-history";
import type { AgentHistory } from "@/core/history/read";
import type { ModelCallRequest } from "@/core/turn/advance";
import { historyItemFromPiMessage } from "@/core/history/items";
import { appendAgentHistory } from "@/core/history/write";
import type { PiMessage } from "@/core/model/pi-messages";
import {
  juniorIdentities,
  juniorThreads,
  juniorTurns,
  juniorUsers,
} from "@/db/schema";
import {
  requestAfterTurnEnded,
  requestBeforeModelCall,
} from "@/turn-steps/background-compaction";
import { patchConfig } from "./config";
import { createAssistantMessage } from "./model-stream";
import { SUITE_EXPERIMENTAL } from "./suite-experimental";
import { MODEL } from "./turn-engine";
import { ACTOR } from "./turn-harness";

type Executor = BaseContext["sql"];

const RESULT_PAIRS = 14;
const RESULT_TOKENS = 14_000;
export const EARLY_RESULT = "early result";

export function distillingApp(app: AppContext): AppContext {
  return patchConfig(app, {
    experimental: { ...SUITE_EXPERIMENTAL, "context-distillation": true },
  });
}

export async function optIn(sql: Executor, threadId: string): Promise<void> {
  const db = sql.db();
  const now = new Date();
  await db.insert(juniorUsers).values({
    id: "user-distillation",
    createdAt: now,
    primaryEmail: "person@example.com",
    primaryEmailNormalized: "person@example.com",
    preferences: { contextDistillation: true },
    updatedAt: now,
  });
  await db.insert(juniorIdentities).values({
    id: "identity:distillation",
    createdAt: now,
    kind: "user",
    provider: "slack",
    providerSubjectId: "U-distillation",
    providerTenantId: ACTOR.teamId,
    updatedAt: now,
    userId: "user-distillation",
  });
  await db
    .update(juniorThreads)
    .set({ actorIdentityId: "identity:distillation" })
    .where(eq(juniorThreads.threadId, threadId));
}

export function assistant(
  content: unknown[],
  timestamp: number,
  usage: Partial<Usage> = {},
): PiMessage {
  return {
    role: "assistant",
    content,
    api: "anthropic-messages",
    provider: "anthropic",
    model: MODEL.id,
    usage,
    stopReason: content.some(
      (part) =>
        typeof part === "object" &&
        part !== null &&
        "type" in part &&
        part.type === "toolCall",
    )
      ? "toolUse"
      : "stop",
    timestamp,
  } as PiMessage;
}

export function person(text: string, timestamp: number): PiMessage {
  return {
    role: "user",
    content: [{ type: "text", text }],
    timestamp,
  } as PiMessage;
}

function toolResult(id: string, text: string, timestamp: number): PiMessage {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: "bash",
    content: [{ type: "text", text }],
    isError: false,
    timestamp,
  } as PiMessage;
}

function bigResult(label: string): string {
  const probe = "checksum ".repeat(1_000);
  const charsPerToken =
    probe.length /
    estimateMessagesTokens([toolResult("probe", probe, 0)], MODEL.id);
  return `${label} ${"checksum ".repeat(Math.floor((RESULT_TOKENS * charsPerToken) / 9))}`;
}

export function toolPairs(
  names: readonly string[],
  start: number,
  usage: Partial<Usage> = {},
): PiMessage[] {
  return names.flatMap((name, index) => [
    assistant(
      [{ type: "toolCall", id: name, name: "bash", arguments: { name } }],
      start + index * 2 + 1,
      usage,
    ),
    toolResult(name, bigResult(name), start + index * 2 + 2),
  ]);
}

export function longTurn(ask: string, inputTokens = 0): PiMessage[] {
  const start = Date.now() - 60_000;
  return [
    person(ask, start),
    ...toolPairs(
      Array.from({ length: RESULT_PAIRS }, (_, index) =>
        index === 0 ? EARLY_RESULT : `result ${index}`,
      ),
      start,
    ),
    assistant([{ type: "text", text: "Found it." }], start + 1_000, {
      input: inputTokens,
      cacheRead: 0,
      cacheWrite: 0,
    }),
  ];
}

export async function appendToTurn(
  sql: Executor,
  threadId: string,
  turnId: string,
  messages: PiMessage[],
): Promise<void> {
  await appendAgentHistory(
    sql,
    threadId,
    turnId,
    messages.map((message) => ({
      item: historyItemFromPiMessage(
        message,
        message.role === "user"
          ? instructionProvenanceFor(ACTOR)
          : contextProvenance,
      ),
      idempotencyKey: `${turnId}-${message.role}-${message.timestamp}`,
      createdAtMs: message.timestamp,
    })),
  );
}

export async function commitTurn(
  sql: Executor,
  threadId: string,
  messages: PiMessage[],
): Promise<string> {
  const turnId = randomUUID();
  await sql.db().insert(juniorTurns).values({
    id: turnId,
    threadId,
    state: "completed",
    priority: 0,
    endedAt: new Date(),
  });
  await appendToTurn(sql, threadId, turnId, messages);
  return turnId;
}

export async function commitExchange(
  sql: Executor,
  threadId: string,
  inputTokens: number,
): Promise<string> {
  return await commitTurn(sql, threadId, [
    person("Thanks.", Date.now() - 1_000),
    assistant([{ type: "text", text: "Any time." }], Date.now(), {
      input: inputTokens,
      cacheRead: 0,
      cacheWrite: 0,
    }),
  ]);
}

export function summaryStream(summary: string) {
  const requests: Context[] = [];
  const streamFn: AgentRequestStreamFn = (_model, context) => {
    requests.push(context);
    const message = createAssistantMessage({
      type: "text",
      text: `<summary>${summary}</summary>`,
    });
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      stream.push({ type: "start", partial: message });
      stream.push({ type: "done", reason: "stop", message });
    });
    return stream;
  };
  return { requests, streamFn };
}

export async function endTurn(
  app: AppContext,
  threadId: string,
  turnId: string,
): Promise<BackgroundCompactionMessage[]> {
  const sent: BackgroundCompactionMessage[] = [];
  const deps = {
    app,
    bot: app.config.bot,
    queue: {
      send: async (message: BackgroundCompactionMessage) =>
        void sent.push(message),
    },
  };
  await requestBeforeModelCall(
    deps,
    { threadId, turnId },
    modelCallRequest({ historyVersion: 0, entries: [], session: threadId }),
    { compacted: false },
  );
  await requestAfterTurnEnded(
    deps,
    { executor: app.sql },
    {
      threadId,
      turnId,
      startedAtMs: undefined,
      endedAtMs: Date.now(),
      outcome: "completed",
      failureCode: undefined,
      failureReason: undefined,
      inputCount: 1,
    },
  );
  return sent;
}

export function modelCallRequest(history: AgentHistory): ModelCallRequest {
  return {
    historyVersion: history.historyVersion,
    history: history.entries,
    session: history.session,
    systemPrompt: "You are Junior.",
    baseSystemPrompt: "You are Junior.",
    newMessages: [],
    tools: [],
    model: MODEL,
  };
}
