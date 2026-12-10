import { randomUUID } from "node:crypto";
import { asc, desc, eq, sql } from "drizzle-orm";
import type { AssistantMessage, Context, Tool } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  contextProvenance,
  instructionProvenanceFor,
} from "@/conversations/provenance";
import type { PiMessage } from "@/core/model/pi-messages";
import { processBackgroundCompaction } from "@/chat/services/background-compaction";
import {
  backgroundCompactionId,
  type BackgroundCompactionMessage,
} from "@/chat/services/background-compaction-queue";
import {
  getAgentBackgroundCompactionMarkTokens,
  getAgentContextCompactionTriggerTokens,
  getAgentContextInputLimitTokens,
} from "@/chat/services/context-budget";
import {
  estimateMessagesTokens,
  estimateRequestOverheadTokens,
} from "@/chat/services/token-estimate";
import { appendHistoryBase } from "@/core/history/base";
import { historyItemFromPiMessage } from "@/core/history/items";
import { loadAgentHistory } from "@/core/history/read";
import type { ModelClient } from "@/core/model/client";
import type { StepTools, ToolDefinition } from "@/core/tool";
import type { TestToolsBuilder } from "../fixtures/turn-engine";
import { TurnFailedError } from "@/core/turn/failure";
import type { TurnEndReport } from "@/core/turn/end-report";
import { appendInput, placeInputs } from "@/core/turn/schedule";
import { TURN_ENDED_TOPIC } from "@/core/turn/topic";
import {
  juniorConversationEvents,
  juniorIdentities,
  juniorTurns,
} from "@/db/schema";
import { requestAfterTurnEnded } from "@/turn-steps/background-compaction";
import { turnCompaction } from "@/turn-steps/compaction";
import { turnGroupKey } from "@/turn-steps/group-key";
import { createAssistantMessage } from "../fixtures/model-stream";
import { compat__turnFailureLabels } from "@/turn-steps/compat__turn-failure";
import { useAppContext } from "../fixtures/app-context";
import { ACTOR } from "../fixtures/turn-harness";
import {
  CONVERSATION_ID,
  MODEL,
  PLACE_EVERY_INPUT,
  sendCallReply,
  sendTool,
  signInCallReply,
  stepWith,
  startTurnEngine,
  userText,
  type Step,
  type TurnEngine,
  waitTool,
} from "../fixtures/turn-engine";

// A core Turn compacts with main's policy, summary request and replacement,
// through the host's `beforeModelCall` hook. Each test sizes the context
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
const SOURCE_ID = "slack:C123:1718000000.000000";
const LONG_TEXT = Array.from(
  { length: 1_500 },
  (_, index) => `step ${index} checksum ${(index * 7_919).toString(16)}`,
).join("\n");

const user = (text: string, timestamp: number): PiMessage =>
  ({ role: "user", content: [{ type: "text", text }], timestamp }) as PiMessage;

const text = (value: string) =>
  createAssistantMessage({ type: "text", text: value });

const summaryReply = (summary: string) => text(`<summary>${summary}</summary>`);

const isSummaryRequest = (request: Context) =>
  JSON.stringify(request.messages.at(-1)).includes(SUMMARY_ASK);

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
async function commitEarlierTurns(
  conversationId = CONVERSATION_ID,
): Promise<PiMessage[]> {
  const now = Date.now();
  const messages: PiMessage[] = [
    user(FIRST_ASK, now - 4_000),
    { ...text("Found it."), timestamp: now - 3_000 } as PiMessage,
    user(EARLIER_ASK, now - 2_000),
    { ...text(LONG_TEXT), timestamp: now - 1_000 } as PiMessage,
  ];
  await testApp().stores.events.append(
    conversationId,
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
    beforeModelCall: turnCompaction({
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
    // The failure comes before the save, so the end commit keeps the ask.
    const history = await engine.loadHistory();
    expect(history.at(-1)).toEqual(userText(ASK));
    expect(
      history.filter((message) => JSON.stringify(message).includes(ASK)),
    ).toHaveLength(1);
  });

  it("swaps in a ready prepared summary without a summary request", async () => {
    const earlier = await commitEarlierTurns();
    const history = await loadAgentHistory(
      { executor: engine.fixture.sql },
      CONVERSATION_ID,
      new Set(),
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

  it("does not compact a History that is only a replacement, even above the threshold", async () => {
    // A replacement can keep a long reply, so it alone can be above the
    // threshold.
    const kept = [
      user(FIRST_ASK, Date.now()),
      { ...text(LONG_TEXT), timestamp: Date.now() } as PiMessage,
    ];
    await testApp().stores.events.replaceHistory(CONVERSATION_ID, {
      createdAtMs: Date.now(),
      data: {
        type: "compaction",
        modelId: MODEL.id,
        replacementHistory: kept.map((message) => ({
          item: historyItemFromPiMessage(
            message,
            message.role === "user"
              ? instructionProvenanceFor(ACTOR)
              : contextProvenance,
          ),
        })),
      },
    });
    await engine.addTestInput(ASK);
    const requests: Context[] = [];

    await engine.wake(
      compactingStep(
        windowAt(0.92, [...kept, user(ASK, Date.now())]),
        [text("Done.")],
        requests,
      ),
    );

    expect(requests.map((request) => request.messages.length)).toEqual([3]);
    expect(await compactionEvents()).toHaveLength(1);
    expect((await engine.readTurn()).state).toBe("completed");
  });

  it("rejects a compaction row that breaks the stored schema before core writes it", async () => {
    const earlier = await commitEarlierTurns();
    await engine.addTestInput(ASK);
    const requests: Context[] = [];
    const step = stepWith(testApp(), [
      summaryReply("Earlier work on the checksum."),
      text("Done."),
    ]);
    // Each cost is finite, but their sum is not, so the row's costUsd is
    // Infinity, which the stored schema rejects.
    const client: ModelClient = {
      complete: async (request, signal) => {
        requests.push(request.context);
        const reply = await step.client.complete(request, signal);
        reply.message.usage.cost = {
          input: 1e296,
          output: 1e296,
          cacheRead: 0,
          cacheWrite: 0,
          total: Number.NaN,
        };
        return reply;
      },
    };

    await engine.wake({
      ...step,
      client,
      beforeModelCall: turnCompaction({
        app: testApp(),
        client,
        bot: {
          contextWindowTokens: windowAt(0.92, [
            ...earlier,
            user(ASK, Date.now()),
          ]),
        },
      }),
    });

    // The summary request ran, and the Turn's request never did.
    expect(requests).toHaveLength(1);
    expect(isSummaryRequest(requests[0]!)).toBe(true);
    expect(await compactionEvents()).toEqual([]);
    expect((await engine.readTurn()).state).not.toBe("completed");
  });

  it("compacts a fork's inherited History, and not the replacement on the next step", async () => {
    // The source's agent history is the fork's History base: its entries
    // have no Turn and no replacement before them.
    const earlier = await commitEarlierTurns(SOURCE_ID);
    const [last] = await testApp()
      .sql.db()
      .select({ seq: juniorConversationEvents.seq })
      .from(juniorConversationEvents)
      .where(eq(juniorConversationEvents.conversationId, SOURCE_ID))
      .orderBy(desc(juniorConversationEvents.seq))
      .limit(1);
    await appendHistoryBase(
      engine.fixture.sql,
      CONVERSATION_ID,
      {
        sourceConversationId: SOURCE_ID,
        historyVersion: 0,
        throughSeq: last!.seq,
      },
      Date.now(),
    );
    await engine.addTestInput(ASK);
    const requests: Context[] = [];
    const step = compactingStep(
      windowAt(0.92, [...earlier, user(ASK, Date.now())]),
      [summaryReply("Earlier work on the checksum."), text("Done.")],
      requests,
    );
    const replaced: boolean[] = [];

    await engine.wake({
      ...step,
      beforeModelCall: async (turn, request, signal) => {
        const result = await step.beforeModelCall!(turn, request, signal);
        replaced.push(result !== undefined);
        return result;
      },
    });

    expect(replaced).toEqual([true, false]);
    expect(requests.filter(isSummaryRequest)).toHaveLength(1);
    expect(await compactionEvents()).toEqual([
      expect.objectContaining({ turnId: engine.turnId }),
    ]);
    expect((await engine.readTurn()).state).toBe("completed");
  });
});

describe("core Turn background summary request", () => {
  const OTHER = "identity:other";
  const contextWindowTokens = 200_000;
  const mark = getAgentBackgroundCompactionMarkTokens(
    MODEL.id,
    contextWindowTokens,
  );

  let sent: BackgroundCompactionMessage[];
  let reports: TurnEndReport[];
  const deps = () => ({
    app: testApp(),
    bot: { contextWindowTokens },
    queue: {
      send: async (message: BackgroundCompactionMessage) =>
        void sent.push(message),
    },
  });

  beforeEach(() => {
    sent = [];
    reports = [];
    // The host's report, as `createEngineContext` wires it.
    engine.engineCtx.reportTurnEnded = async (report) => {
      reports.push(report);
      await requestAfterTurnEnded(deps(), engine.engineCtx, report);
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * A step whose model reports each request's input at the background mark,
   * and that records each request's context. Its compaction saves each
   * request's prefix only when `withQueue(true)` builds it.
   */
  function step(replies: AssistantMessage[], tools: ToolDefinition[] = []) {
    const base = stepWith(testApp(), replies, tools);
    const requests: Context[] = [];
    const client = {
      complete: async (
        request: Parameters<typeof base.client.complete>[0],
        signal: AbortSignal,
      ) => {
        requests.push(request.context);
        const reply = await base.client.complete(request, signal);
        const { usage } = reply.message;
        return {
          ...reply,
          message: {
            ...reply.message,
            usage: { ...usage, input: mark, totalTokens: mark + usage.output },
          },
        };
      },
    };
    const withQueue = (saves: boolean): Step => ({
      ...base,
      client,
      beforeModelCall: turnCompaction({
        app: testApp(),
        client,
        bot: { contextWindowTokens },
        ...(saves ? { backgroundCompactionQueue: deps().queue } : undefined),
      }),
    });
    return { requests, withQueue };
  }

  async function backgroundFacts() {
    const events = await engine.fixture.sql
      .db()
      .select()
      .from(juniorConversationEvents)
      .where(eq(juniorConversationEvents.conversationId, CONVERSATION_ID))
      .orderBy(asc(juniorConversationEvents.seq));
    return events.filter(
      (event) =>
        event.type === "compaction_requested" ||
        event.type === "compaction_prepared",
    );
  }

  it("requests after the Turn's last reply once, when its first Turn-ended send fails", async () => {
    await engine.addTestInput(ASK);
    const { requests, withQueue } = step([text("Done.")]);
    const send = engine.queue.send.bind(engine.queue);
    let failed = false;
    vi.spyOn(engine.queue, "send").mockImplementation(
      async (topic, payload, options) => {
        if (!failed && topic === TURN_ENDED_TOPIC) {
          failed = true;
          throw new Error("The queue is down");
        }
        return await send(topic, payload, options);
      },
    );

    await expect(engine.wake(withQueue(true))).rejects.toThrow(
      "The queue is down",
    );
    expect((await engine.readTurn()).state).toBe("completed");
    expect(sent).toEqual([]);

    // The next wake sends the Turn-ended message and reports the Turn.
    await engine.wake(withQueue(true));
    expect(reports).toEqual([
      expect.objectContaining({ turnId: engine.turnId, outcome: "completed" }),
    ]);
    expect(sent).toHaveLength(1);
    const snapshot = await testApp().state.get(
      `${backgroundCompactionId(sent[0]!)}:snapshot`,
    );
    expect(snapshot).toMatchObject({
      modelId: MODEL.id,
      inputSize: mark,
      systemPrompt: requests[0]!.systemPrompt,
    });

    // A second report of the Turn writes no second request.
    await requestAfterTurnEnded(deps(), engine.engineCtx, reports[0]!);
    expect(sent).toHaveLength(1);
    expect((await backgroundFacts()).map((event) => event.type)).toEqual([
      "compaction_requested",
    ]);
  });

  it("requests without a snapshot when no prefix was saved, so the job records a failed attempt", async () => {
    await engine.addTestInput(ASK);

    await engine.wake(step([text("Done.")]).withQueue(false));
    expect(sent).toHaveLength(1);
    await processBackgroundCompaction(testApp(), sent[0]!);

    expect((await backgroundFacts()).map((event) => event.payload)).toEqual([
      expect.objectContaining({ markSeq: sent[0]!.markSeq }),
      expect.objectContaining({
        outcome: "failed",
        errorType: "snapshot_missing",
      }),
    ]);
  });

  it("requests after a reply whose tool batch ends the Turn", async () => {
    await engine.addTestInput(ASK);
    const answer: ToolDefinition = {
      ...sendTool([]),
      execute: () =>
        Promise.resolve({
          content: [{ type: "text", text: "Answered." }],
          endsTurn: true,
        }),
    };
    const turnStep = step([sendCallReply()], [answer]).withQueue(true);

    await engine.wake(turnStep);

    expect((await engine.readTurn()).state).toBe("completed");
    expect(sent).toHaveLength(1);
  });

  /** Tools for each step in order, as the host builds them per step. */
  function toolsPerStep(
    ...steps: Array<Omit<StepTools, "client">>
  ): TestToolsBuilder {
    return () => {
      const next = steps.shift();
      return next
        ? Promise.resolve(next)
        : Promise.reject(
            new TurnFailedError("The tools could not be built", {
              failureCode: "step_failed",
            }),
          );
    };
  }

  it("requests after a failed Turn's last stored reply, as main requests after each model call", async () => {
    await engine.addTestInput(ASK);
    const { withQueue } = step([text("Not yet.")]);

    // The text reply does not end the Turn, and the next step fails
    // before its model request.
    await engine.wake({
      ...withQueue(true),
      tools: toolsPerStep({
        definitions: [],
        onSilentEnd: () => Promise.resolve([]),
        waitBeforeRequest: () => Promise.resolve(undefined),
        afterReply: () => Promise.resolve([]),
        close: () => {},
        onTextStop: () => Promise.resolve("continue"),
      }),
    });

    expect((await engine.readTurn()).state).toBe("failed");
    expect(sent).toHaveLength(1);
  });

  it("requests nothing for a failed Turn whose last reply's tool batch never finished", async () => {
    await engine.addTestInput("Send it.");
    const { withQueue } = step([sendCallReply()]);

    await engine.wake({
      ...withQueue(true),
      tools: toolsPerStep({
        definitions: [sendTool([])],
        onSilentEnd: () => Promise.resolve([]),
        waitBeforeRequest: () => Promise.resolve(undefined),
        afterReply: () => Promise.resolve([]),
        close: () => {},
      }),
    });

    expect((await engine.readTurn()).state).toBe("failed");
    expect(sent).toEqual([]);
  });

  /**
   * A read call whose result, with the reply's input at the mark, brings
   * the next request between the compaction threshold and the input limit.
   */
  function oversizedRead() {
    const trigger = getAgentContextCompactionTriggerTokens(
      MODEL.id,
      contextWindowTokens,
    );
    const limit = getAgentContextInputLimitTokens(
      MODEL.id,
      contextWindowTokens,
    );
    const target = mark + Math.round(((trigger + limit) / 2 - mark) * 0.9);
    const line = "deploy log line\n";
    const result = (text: string): PiMessage =>
      ({
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "read",
        content: [{ type: "text", text }],
        isError: false,
        timestamp: Date.now(),
      }) as PiMessage;
    const perLine =
      estimateMessagesTokens([result(line.repeat(1_000))], MODEL.id) / 1_000;
    const log = line.repeat(Math.round((target - mark) / perLine));
    const readTool: ToolDefinition = {
      name: "read",
      description: "Reads the deploy log.",
      parameters: { type: "object", properties: {} },
      replay: "safe",
      execute: () =>
        Promise.resolve({ content: [{ type: "text", text: log }] }),
    };
    const call = createAssistantMessage({
      type: "toolCalls",
      calls: [{ name: "read", arguments: {}, id: "call-1" }],
    });
    return {
      call,
      tools: {
        definitions: [readTool],
        onSilentEnd: () => Promise.resolve([]),
        waitBeforeRequest: () => Promise.resolve(undefined),
        afterReply: () => Promise.resolve([]),
        close: () => {},
      },
    };
  }

  it("requests nothing for a failed Turn whose last reply came before a History replacement", async () => {
    const { call, tools } = oversizedRead();
    await engine.addTestInput(ASK);
    const { withQueue } = step([call, summaryReply("Read the deploy log.")]);

    // The model call, the tool call and the compaction each take a step.
    // Then the step after the replacement fails before its model request.
    await engine.wake({
      ...withQueue(true),
      tools: toolsPerStep(tools, tools, tools),
    });

    expect(await compactionEvents()).toHaveLength(1);
    expect((await engine.readTurn()).state).toBe("failed");
    expect(sent).toEqual([]);
  });

  it("still compacts and ends the Turn when saving the request prefix fails", async () => {
    const { call, tools } = oversizedRead();
    await engine.addTestInput(ASK);
    const state = testApp().state;
    const set = state.set.bind(state);
    vi.spyOn(state, "set").mockImplementation((key, ...rest) =>
      key.startsWith("junior:turn-request-prefix:")
        ? Promise.reject(new Error("state unavailable"))
        : set(key, ...rest),
    );
    const { withQueue } = step([
      call,
      summaryReply("Read the deploy log."),
      text("Done."),
    ]);

    await engine.wake({
      ...withQueue(true),
      tools: toolsPerStep(tools, tools, tools, tools),
    });

    expect(await compactionEvents()).toHaveLength(1);
    expect((await engine.readTurn()).state).toBe("completed");
  });

  it("requests nothing for a Turn whose sign-in wait expires", async () => {
    await engine.addTestInput("Open the PR.");
    const { withQueue } = step([signInCallReply()], [waitTool("auth:test")]);
    await engine.wake(withQueue(true));
    expect((await engine.readTurn()).state).toBe("waiting");

    await engine.fixture.sql
      .db()
      .update(juniorTurns)
      .set({ waitUntil: sql`now() - interval '1 second'` })
      .where(eq(juniorTurns.id, engine.turnId));
    await engine.wake(withQueue(true));

    expect(reports).toEqual([
      expect.objectContaining({ turnId: engine.turnId, outcome: "cancelled" }),
    ]);
    expect(sent).toEqual([]);
  });

  it("requests nothing for a Turn superseded on a reply that calls tools", async () => {
    await engine.fixture.sql.db().insert(juniorIdentities).values({
      createdAt: new Date(),
      id: OTHER,
      kind: "user",
      provider: "slack",
      providerSubjectId: "U456",
      providerTenantId: "T123",
      updatedAt: new Date(),
    });
    await engine.addTestInput("Send it.");
    const { withQueue } = step([sendCallReply()], [sendTool([])]);
    const superseding = withQueue(true);
    const source = {
      kind: "slack",
      teamId: "T123",
      channelId: "C123",
      visibility: "public",
    } as const;

    await engine.advance({
      ...superseding,
      client: {
        complete: async (request, signal) => {
          await appendInput(engine.engineCtx, {
            conversationId: CONVERSATION_ID,
            actorIdentityId: OTHER,
            groupKey: turnGroupKey(OTHER, source),
            payload: { text: "Something else." },
            idempotencyKey: `slack-event:${randomUUID()}`,
            sentAt: new Date(),
            source,
            destination: null,
            destinationKey: null,
            delivery: "interrupt",
          });
          await placeInputs(
            engine.engineCtx,
            CONVERSATION_ID,
            PLACE_EVERY_INPUT,
          );
          return await superseding.client!.complete(request, signal);
        },
      },
    });

    expect(reports).toEqual([
      expect.objectContaining({ turnId: engine.turnId, outcome: "cancelled" }),
    ]);
    expect(sent).toEqual([]);
  });
});
