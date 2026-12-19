import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import type { Context } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppContext } from "@/app/context";
import { coreRegistrations } from "@/chat/plugins/core-registrations";
import { processPluginTask } from "@/chat/plugins/task-runner";
import { estimateMessagesTokens } from "@/chat/services/token-estimate";
import { appendAgentHistory } from "@/core/history/write";
import { historyItemFromPiMessage } from "@/core/history/items";
import type { PiMessage } from "@/core/model/pi-messages";
import {
  juniorIdentities,
  juniorThreadEvents,
  juniorThreads,
  juniorTurns,
  juniorUsers,
} from "@/db/schema";
import { turnCompaction } from "@/turn-steps/compaction";
import {
  contextProvenance,
  instructionProvenanceFor,
} from "@/threads/provenance";
import { installGateway } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { patchConfig } from "../fixtures/config";
import { createAssistantMessage } from "../fixtures/model-stream";
import { SUITE_EXPERIMENTAL } from "../fixtures/suite-experimental";
import { ACTOR } from "../fixtures/turn-harness";
import {
  MODEL,
  stepWith,
  startTurnEngine,
  THREAD_ID,
  type Step,
  type TurnEngine,
} from "../fixtures/turn-engine";

const testApp = useAppContext();
let engine: TurnEngine;

beforeEach(async () => {
  engine = await startTurnEngine(testApp(), { appDatabase: true });
});

afterEach(async () => {
  await engine.close();
});

const FIRST_ASK = "Find the deploy checksum.";
const ASK = "Check the deploy.";
const OBSERVATION = "(10:00) 🔴 The deploy checksum of build 7421 is 9f3a.";
const RESULT_PAIRS = 14;
const RESULT_TOKENS = 14_000;
const EARLY_RESULT = "early result";

function distillingApp(): AppContext {
  return patchConfig(testApp(), {
    experimental: { ...SUITE_EXPERIMENTAL, "context-distillation": true },
  });
}

async function optIn(): Promise<void> {
  const db = engine.fixture.sql.db();
  const now = new Date();
  await db.insert(juniorUsers).values({
    id: "user-distillation",
    createdAt: now,
    primaryEmail: "person@example.com",
    primaryEmailNormalized: "person@example.com",
    preferences: { contextDistillation: true },
    updatedAt: now,
  });
  await db
    .update(juniorIdentities)
    .set({ userId: "user-distillation" })
    .where(eq(juniorIdentities.id, "identity:actor"));
  await db
    .update(juniorThreads)
    .set({ actorIdentityId: "identity:actor" })
    .where(eq(juniorThreads.threadId, THREAD_ID));
}

function assistant(content: unknown[], timestamp: number): PiMessage {
  return {
    role: "assistant",
    content,
    api: "anthropic-messages",
    provider: "anthropic",
    model: MODEL.id,
    usage: {},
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

function resultText(index: number): string {
  const probe = "checksum ".repeat(1_000);
  const sample: PiMessage = {
    role: "toolResult",
    toolCallId: "probe",
    toolName: "bash",
    content: [{ type: "text", text: probe }],
    isError: false,
    timestamp: 0,
  } as PiMessage;
  const charsPerToken =
    probe.length / estimateMessagesTokens([sample], MODEL.id);
  const label = index === 0 ? EARLY_RESULT : `result ${index}`;
  return `${label} ${"checksum ".repeat(Math.floor((RESULT_TOKENS * charsPerToken) / 9))}`;
}

async function commitLongTurn(): Promise<string> {
  const turnId = randomUUID();
  await engine.fixture.sql.db().insert(juniorTurns).values({
    id: turnId,
    threadId: THREAD_ID,
    state: "completed",
    priority: 0,
    endedAt: new Date(),
  });
  const start = Date.now() - 60_000;
  const messages: PiMessage[] = [
    {
      role: "user",
      content: [{ type: "text", text: FIRST_ASK }],
      timestamp: start,
    } as PiMessage,
  ];
  for (let index = 0; index < RESULT_PAIRS; index += 1) {
    const id = `call-${index}`;
    messages.push(
      assistant(
        [{ type: "toolCall", id, name: "bash", arguments: { index } }],
        start + index * 2 + 1,
      ),
      {
        role: "toolResult",
        toolCallId: id,
        toolName: "bash",
        content: [{ type: "text", text: resultText(index) }],
        isError: false,
        timestamp: start + index * 2 + 2,
      } as PiMessage,
    );
  }
  messages.push(
    assistant([{ type: "text", text: "Found it." }], start + 1_000),
  );
  await appendAgentHistory(
    engine.fixture.sql,
    THREAD_ID,
    turnId,
    messages.map((message, index) => ({
      item: historyItemFromPiMessage(
        message,
        message.role === "user"
          ? instructionProvenanceFor(ACTOR)
          : contextProvenance,
      ),
      idempotencyKey: `long-turn-${index}`,
      createdAtMs: start + index,
    })),
  );
  return turnId;
}

async function observe(app: AppContext, turnId: string): Promise<void> {
  await processPluginTask(
    {
      plugin: "distillation",
      name: "observe",
      params: { threadId: THREAD_ID, sessionId: turnId },
    },
    { app },
  );
}

function turnStartStep(app: AppContext, requests: Context[]): Step {
  const step = stepWith(app, [
    createAssistantMessage({ type: "text", text: "Done." }),
  ]);
  const client = {
    complete: (
      request: Parameters<typeof step.client.complete>[0],
      signal: AbortSignal,
    ) => {
      requests.push(request.context);
      return step.client.complete(request, signal);
    },
  };
  return {
    ...step,
    client,
    beforeModelCall: turnCompaction({
      app,
      client,
      registrations: coreRegistrations(app),
      bot: { contextWindowTokens: 1_000_000 },
    }),
  };
}

async function recordedObservations() {
  return (await eventsOfType("structured_event")).filter((row) =>
    JSON.stringify(row.payload).includes("observations_recorded"),
  );
}

async function eventsOfType(type: string) {
  return await engine.fixture.sql
    .db()
    .select()
    .from(juniorThreadEvents)
    .where(eq(juniorThreadEvents.threadId, THREAD_ID))
    .orderBy(desc(juniorThreadEvents.seq))
    .then((rows) => rows.filter((row) => row.type === type));
}

describe("context distillation", () => {
  it("records observations after a long Turn and replaces older history with them at the next Turn", async () => {
    const app = distillingApp();
    await optIn();
    const gateway = await installGateway();
    for (let index = 0; index < 12; index += 1) {
      gateway.replyObject("Extract NEW observations", {
        observations: OBSERVATION,
      });
    }

    await observe(app, await commitLongTurn());

    expect(await recordedObservations()).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          content: expect.objectContaining({
            observations: expect.any(String),
          }),
        }),
      }),
    ]);

    await engine.addTestInput(ASK);
    const requests: Context[] = [];
    await engine.wake(turnStartStep(app, requests));

    const sent = JSON.stringify(requests[0]!.messages);
    expect(sent).toContain(OBSERVATION);
    expect(sent).toContain(FIRST_ASK);
    expect(sent).not.toContain(EARLY_RESULT);
    expect(await eventsOfType("compaction")).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          details: expect.objectContaining({ reason: "distillation" }),
        }),
      }),
    ]);
  });

  it("keeps raw history when the person who started the Thread has not opted in", async () => {
    const app = distillingApp();
    await installGateway();

    await observe(app, await commitLongTurn());
    await engine.addTestInput(ASK);
    const requests: Context[] = [];
    await engine.wake(turnStartStep(app, requests));

    expect(await recordedObservations()).toEqual([]);
    expect(JSON.stringify(requests[0]!.messages)).toContain(EARLY_RESULT);
    expect(await eventsOfType("compaction")).toEqual([]);
  });
});
