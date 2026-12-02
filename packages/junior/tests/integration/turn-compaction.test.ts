import { desc, eq } from "drizzle-orm";
import type { AssistantMessage, Context, Tool } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  contextProvenance,
  instructionProvenanceFor,
} from "@/chat/conversations/provenance";
import type { PiMessage } from "@/chat/pi/messages";
import {
  estimateMessagesTokens,
  estimateRequestOverheadTokens,
} from "@/chat/services/token-estimate";
import { historyItemFromPiMessage } from "@/core/history/items";
import { loadAgentHistory } from "@/core/history/read";
import type { ToolDefinition } from "@/core/tool";
import { juniorConversationEvents } from "@/db/schema";
import { turnCompaction } from "@/turn-steps/compaction";
import { createAssistantMessage } from "../fixtures/model-stream";
import { compat__turnFailureLabels } from "@/turn-steps/compat__turn-failure";
import { useAppContext } from "../fixtures/app-context";
import { ACTOR } from "../fixtures/turn-harness";
import {
  CONVERSATION_ID,
  MODEL,
  stepWith,
  startTurnEngine,
  userText,
  type Step,
  type TurnEngine,
} from "../fixtures/turn-engine";

// A core Turn compacts with main's policy, summary request and replacement,
// through the host's `compactHistory` hook. Each test sizes the context
// window from its own history, so the estimate lands where the test needs
// it: between the compaction threshold (90%) and the input limit (95%), or
// past the limit.

const testApp = useAppContext();
let engine: TurnEngine;

beforeEach(async () => {
  // Main's compaction reads the app's event store, so the Turn engine uses
  // the same database.
  engine = await startTurnEngine(testApp(), { appDatabase: true });
});

afterEach(async () => {
  await engine.close();
});

const SYSTEM_PROMPT = "You are Junior.";
const SUMMARY_ASK = "Write a summary of the conversation so far.";
const FIRST_ASK = "Find the deploy checksum.";
const EARLIER_ASK = "Compare it with build 7421.";
const ASK = "Check the deploy.";
const LONG_TEXT = Array.from(
  { length: 1_500 },
  (_, index) => `step ${index} checksum ${(index * 7_919).toString(16)}`,
).join("\n");

const user = (text: string, timestamp: number): PiMessage =>
  ({ role: "user", content: [{ type: "text", text }], timestamp }) as PiMessage;

const text = (value: string) =>
  createAssistantMessage({ type: "text", text: value });

const summaryReply = (summary: string) => text(`<summary>${summary}</summary>`);

/** A context window where `messages` estimate at `ratio` of it. */
function windowAt(
  ratio: number,
  messages: PiMessage[],
  tools: Tool[] = [],
): number {
  const tokens =
    estimateMessagesTokens(messages, MODEL.id) +
    estimateRequestOverheadTokens(SYSTEM_PROMPT, tools, MODEL.id);
  return Math.round(tokens / ratio);
}

/** Two earlier Turns: each ask, a short reply and then a long one. */
async function commitEarlierTurns(): Promise<PiMessage[]> {
  const now = Date.now();
  const messages: PiMessage[] = [
    user(FIRST_ASK, now - 4_000),
    { ...text("Found it."), timestamp: now - 3_000 } as PiMessage,
    user(EARLIER_ASK, now - 2_000),
    { ...text(LONG_TEXT), timestamp: now - 1_000 } as PiMessage,
  ];
  await testApp().stores.events.append(
    CONVERSATION_ID,
    messages.map((message, index) => ({
      data: historyItemFromPiMessage(
        message,
        message.role === "user"
          ? instructionProvenanceFor(ACTOR)
          : contextProvenance,
      ),
      idempotencyKey: `earlier-${index}`,
      createdAtMs: now - 4_000 + index * 1_000,
    })),
  );
  return messages;
}

/**
 * A step that compacts with `contextWindowTokens`, whose model gives
 * `replies` in order, and that records each request's context.
 */
function compactingStep(
  contextWindowTokens: number,
  replies: AssistantMessage[],
  requests: Context[],
  tools: ToolDefinition[] = [],
): Step {
  const step = stepWith(testApp(), replies, tools);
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
    compactHistory: turnCompaction({
      app: testApp(),
      client,
      bot: { contextWindowTokens },
    }),
  };
}

async function compactionEvents() {
  return await engine.fixture.sql
    .db()
    .select()
    .from(juniorConversationEvents)
    .where(eq(juniorConversationEvents.conversationId, CONVERSATION_ID))
    .orderBy(desc(juniorConversationEvents.seq))
    .then((rows) => rows.filter((row) => row.type === "compaction"));
}

describe("core Turn compaction", () => {
  it("at Turn start, summarizes the earlier history and sends the earlier ask, the summary and the input once", async () => {
    const earlier = await commitEarlierTurns();
    await engine.addTestInput(ASK);
    const requests: Context[] = [];

    await engine.wake(
      compactingStep(
        windowAt(0.92, [...earlier, user(ASK, Date.now())]),
        [summaryReply("Earlier work on the checksum."), text("Done.")],
        requests,
      ),
    );

    expect(requests).toHaveLength(2);
    // The summary request is the history alone, plus the summary ask.
    expect(requests[0]).toMatchObject({
      systemPrompt: SYSTEM_PROMPT,
      messages: [
        userText(FIRST_ASK),
        expect.objectContaining({ role: "assistant" }),
        userText(EARLIER_ASK),
        expect.objectContaining({ role: "assistant" }),
        userText(expect.stringContaining(SUMMARY_ASK)),
      ],
    });
    // Main keeps the earlier asks at Turn start, not only the last one.
    expect(requests[1]!.messages).toEqual([
      userText(FIRST_ASK),
      userText(EARLIER_ASK),
      userText(expect.stringContaining("Earlier work on the checksum.")),
      userText(ASK),
    ]);
    // Core commits the replacement as the step's, not the hook.
    expect(await compactionEvents()).toEqual([
      expect.objectContaining({ turnId: engine.turnId }),
    ]);
    expect((await engine.readTurn()).state).toBe("completed");
  });

  it("between model calls, keeps the Turn's ask before the summary", async () => {
    const readTool: ToolDefinition = {
      name: "read",
      description: "Reads the deploy log.",
      parameters: { type: "object", properties: {} },
      replay: "safe",
      execute: () =>
        Promise.resolve({ content: [{ type: "text", text: LONG_TEXT }] }),
    };
    const call = createAssistantMessage({
      type: "toolCalls",
      calls: [{ name: "read", arguments: {}, id: "call-1" }],
    });
    await engine.addTestInput(ASK);
    const requests: Context[] = [];
    const contextWindowTokens = windowAt(
      0.92,
      [
        user(ASK, Date.now()),
        call as PiMessage,
        {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "read",
          content: [{ type: "text", text: LONG_TEXT }],
          isError: false,
          timestamp: Date.now(),
        } as PiMessage,
      ],
      [readTool],
    );

    await engine.wake(
      compactingStep(
        contextWindowTokens,
        [call, summaryReply("Read the deploy log."), text("Done.")],
        requests,
        [readTool],
      ),
    );

    expect(requests).toHaveLength(3);
    expect(requests[1]!.messages.at(-1)).toEqual(
      userText(expect.stringContaining(SUMMARY_ASK)),
    );
    expect(requests[2]!.messages).toEqual([
      userText(ASK),
      userText(expect.stringContaining("Read the deploy log.")),
    ]);
    expect((await engine.readTurn()).state).toBe("completed");
  });

  it("keeps the history and sends the request when the summary fails below the input limit", async () => {
    const earlier = await commitEarlierTurns();
    await engine.addTestInput(ASK);
    const requests: Context[] = [];

    await engine.wake(
      compactingStep(
        windowAt(0.92, [...earlier, user(ASK, Date.now())]),
        [text("No tags."), text("Still no tags."), text("Done.")],
        requests,
      ),
    );

    expect(requests).toHaveLength(3);
    expect(requests[2]!.messages).toEqual([
      userText(FIRST_ASK),
      expect.objectContaining({ role: "assistant" }),
      userText(EARLIER_ASK),
      expect.objectContaining({ role: "assistant" }),
      userText(ASK),
    ]);
    expect(await compactionEvents()).toEqual([]);
    expect((await engine.readTurn()).state).toBe("completed");
  });

  it("fails the Turn as a failed model run when the summary fails at the input limit", async () => {
    const earlier = await commitEarlierTurns();
    await engine.addTestInput(ASK);
    const requests: Context[] = [];

    await engine.wake(
      compactingStep(
        windowAt(0.98, [...earlier, user(ASK, Date.now())]),
        [text("No tags."), text("Still no tags.")],
        requests,
      ),
    );

    expect(requests).toHaveLength(2);
    const turn = await engine.readTurn();
    expect(turn).toMatchObject({
      state: "failed",
      failureCode: "model_failed",
      failureReason: "unknown",
    });
    expect(compat__turnFailureLabels(turn)).toEqual({
      failureCode: "model_execution_failed",
      failureReason: "unknown",
    });
  });

  it("swaps in a ready prepared summary without a summary request", async () => {
    const earlier = await commitEarlierTurns();
    const history = await loadAgentHistory(
      { executor: engine.fixture.sql },
      CONVERSATION_ID,
    );
    await testApp().stores.events.append(CONVERSATION_ID, [
      {
        createdAtMs: Date.now(),
        data: {
          type: "compaction_prepared",
          markSeq: history.entries.at(-1)!.seq,
          historyVersion: history.historyVersion,
          modelId: MODEL.id,
          outcome: "ready",
          summary: "The person asked for the deploy checksum.",
        },
      },
    ]);
    await engine.addTestInput(ASK);
    const requests: Context[] = [];

    await engine.wake(
      compactingStep(
        windowAt(0.92, [...earlier, user(ASK, Date.now())]),
        [text("Done.")],
        requests,
      ),
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]!.messages).toEqual([
      userText(FIRST_ASK),
      userText(EARLIER_ASK),
      userText(
        expect.stringContaining("The person asked for the deploy checksum."),
      ),
      userText(ASK),
    ]);
    expect((await engine.readTurn()).state).toBe("completed");
  });
});
