import { randomUUID } from "node:crypto";
import type { Usage } from "@earendil-works/pi-ai";
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context";
import type { BaseContext } from "@/base-context";
import { estimateMessagesTokens } from "@/chat/pi/token-estimate";
import { contextProvenance, instructionProvenanceFor } from "@/chat/provenance";
import type { BackgroundCompactionQueue } from "@/chat/compaction/background-compaction-queue";
import { historyItemFromPiMessage } from "@/core/history/items";
import { appendAgentHistory } from "@/core/history/write";
import type { PiMessage } from "@/core/model/pi-messages";
import {
  juniorIdentities,
  juniorThreads,
  juniorTurns,
  juniorUsers,
} from "@/db/schema";
import { processPluginTask } from "@/turn-steps/plugin-task-runner";
import { patchConfig } from "./config";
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

function resultText(index: number): string {
  const probe = "checksum ".repeat(1_000);
  const charsPerToken =
    probe.length /
    estimateMessagesTokens([toolResult("probe", probe, 0)], MODEL.id);
  const label = index === 0 ? EARLY_RESULT : `result ${index}`;
  return `${label} ${"checksum ".repeat(Math.floor((RESULT_TOKENS * charsPerToken) / 9))}`;
}

export function longTurn(ask: string): PiMessage[] {
  const start = Date.now() - 60_000;
  return [
    person(ask, start),
    ...Array.from({ length: RESULT_PAIRS }, (_, index) => {
      const id = `call-${index}`;
      return [
        assistant(
          [{ type: "toolCall", id, name: "bash", arguments: { index } }],
          start + index * 2 + 1,
        ),
        toolResult(id, resultText(index), start + index * 2 + 2),
      ];
    }).flat(),
    assistant([{ type: "text", text: "Found it." }], start + 1_000),
  ];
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
  await appendAgentHistory(
    sql,
    threadId,
    turnId,
    messages.map((message, index) => ({
      item: historyItemFromPiMessage(
        message,
        message.role === "user"
          ? instructionProvenanceFor(ACTOR)
          : contextProvenance,
      ),
      idempotencyKey: `${turnId}-${index}`,
      createdAtMs: message.timestamp,
    })),
  );
  return turnId;
}

export async function observe(
  app: AppContext,
  threadId: string,
  turnId: string,
  backgroundCompactionQueue?: BackgroundCompactionQueue,
): Promise<void> {
  await processPluginTask(
    {
      plugin: "distillation",
      name: "observe",
      params: { threadId, sessionId: turnId },
    },
    { app, backgroundCompactionQueue },
  );
}
