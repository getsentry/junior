import { eq, sql } from "drizzle-orm";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { EngineContext } from "@/core/engine-context";
import { fragment, type FragmentMessage, loader } from "@/core/prompt/layout";
import type { ToolDefinition } from "@/core/tool";
import { TurnFailedError } from "@/core/turn/failure";
import { findUnreadInputs } from "@/core/turn/inbox";
import { stopTurns } from "@/core/turn/schedule";
import { markEndWorkDone } from "@/core/turn/state";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";
import {
  modelCalls,
  modelRejected,
  replyRule,
  setModelReplies,
} from "../fixtures/ai-emulator";
import type { LocalJuniorSqlFixture } from "../fixtures/sql";
import {
  capabilitySections,
  createTurnHarness,
  ONE_STEP_LEASE_MS,
  personText,
  turnContext,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  CONVERSATION_ID,
  MAX_ATTEMPTS,
  MODEL,
  MOVE_EVERY_INPUT,
  sendCallReply,
  stepWith,
  sendTool,
  startTurnEngine,
  storedReply,
  testInputs,
  promptForEveryTurn,
  testPrompt,
  type TurnEngine,
  userText,
} from "../fixtures/turn-engine";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

// The end of a Turn through advanceTurn: what a failed Turn drops or hands
// on, and how a new Turn closes an earlier Turn's tool calls.

let harness: TurnHarness;
let engine: TurnEngine;
let fixture: LocalJuniorSqlFixture;
let turnId: string;

afterEach(() => {
  vi.restoreAllMocks();
});

async function readInputs(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
) {
  return executor
    .db()
    .select({
      id: juniorTurnInbox.id,
      turnId: juniorTurnInbox.turnId,
      idempotencyKey: juniorTurnInbox.idempotencyKey,
    })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.conversationId, conversationId))
    .orderBy(juniorTurnInbox.createdAt);
}

/** The Turn of the Conversation that took the inputs of a Turn. */
async function readOtherTurn(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  ofTurnId: string,
) {
  const turns = await executor
    .db()
    .select({ id: juniorTurns.id, state: juniorTurns.state })
    .from(juniorTurns)
    .where(eq(juniorTurns.conversationId, conversationId));
  return turns.find((turn) => turn.id !== ofTurnId);
}

/** The error result that closes a tool call of an earlier Turn. */
function danglingResult(toolCallId: string, text: string) {
  return expect.objectContaining({
    role: "toolResult",
    toolCallId,
    isError: true,
    content: [{ type: "text", text }],
  });
}

// The real path: an input goes through appendInput, and the host's wake
// consumer runs the steps from the queue.
describe("advanceTurn at the end of a Turn", () => {
  /** Starts this test's harness, whose steps give the model `tools`. */
  async function startHarness(tools: ToolDefinition[] = [], leaseMs?: number) {
    harness = await createTurnHarness(testApp(), { tools, leaseMs });
    onTestFinished(() => harness.close());
  }

  it("closes an earlier Turn's pending tool calls without running them, and the model sees the results", async () => {
    const executed: string[] = [];
    // One step per wake, so the Turn can fail between the model step and its
    // tool step.
    await startHarness(
      [
        sendTool(executed),
        { ...sendTool(executed), name: "lookup", replay: "safe" as const },
      ],
      ONE_STEP_LEASE_MS,
    );
    const { engineCtx } = harness;
    const reply = createAssistantMessage({
      type: "toolCalls",
      calls: [
        { name: "send", arguments: {}, id: "call-1" },
        { name: "lookup", arguments: {}, id: "call-2" },
      ],
    });
    const checked = createAssistantMessage({ type: "text", text: "Checked." });
    await setModelReplies([
      reply,
      // Answers only a request that carries the closed calls' results.
      { ...replyRule(checked), match: { hasToolResult: true } },
    ]);
    const first = await harness.send({ text: "How many Turns?" });
    await harness.runWake();
    // The Turn fails with its tool calls pending, and a new Turn starts.
    await engineCtx.executor
      .db()
      .update(juniorTurns)
      .set({ state: "failed", endedAt: sql`now()` })
      .where(eq(juniorTurns.id, first.turnId));
    const next = await harness.send({ text: "Did it send?" });

    await harness.runUntilIdle();

    expect(executed).toEqual([]);
    await expect(harness.turn(next.turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(harness.history()).resolves.toEqual([
      capabilitySections(),
      turnContext(),
      personText("How many Turns?"),
      storedReply(reply),
      danglingResult(
        "call-1",
        "The previous Turn ended before this call's result was saved. It may or may not have run. Check its effect before you call it again.",
      ),
      danglingResult(
        "call-2",
        "The previous Turn ended before this call returned, so there is no result. Call it again if you still need it.",
      ),
      turnContext(),
      personText("Did it send?"),
      storedReply(checked),
    ]);
  });
});

describe("advanceTurn when host code fails the Turn", () => {
  it("ends the Turn as failed on the first try, and runs no tool of the batch", async () => {
    const executed: string[] = [];
    harness = await createTurnHarness(testApp(), {
      tools: () =>
        Promise.resolve({
          definitions: [sendTool(executed)],
          hooks: {
            beforeBatch: () =>
              Promise.reject(
                new TurnFailedError("tool_call_limit", {
                  failureCode: "step_failed",
                  eventId: "event-1",
                }),
              ),
          },
          onSilentEnd: () => Promise.resolve(undefined),
          waitBeforeRequest: () => Promise.resolve(undefined),
          afterReply: () => Promise.resolve([]),
          close: () => {},
        }),
    });
    onTestFinished(() => harness.close());
    await setModelReplies([
      createAssistantMessage({
        type: "toolCalls",
        calls: [{ name: "send", arguments: {}, id: "call-1" }],
      }),
    ]);
    const { turnId } = await harness.send({ text: "How many Turns?" });

    await harness.runUntilIdle();

    expect(executed).toEqual([]);
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
      attempts: 1,
      endReason: "tool_call_limit",
      failureCode: "step_failed",
      failureEventId: "event-1",
    });
  });
});

// These cases need a fault or a timing that no edge can give: an input that
// arrives while the model request runs, or a prompt loader that fails.
describe("advanceTurn at the end of a Turn, with a test step", () => {
  beforeEach(async () => {
    engine = await startTurnEngine(testApp());
    ({ fixture, turnId } = engine);
  });

  afterEach(async () => {
    await engine.close();
  });

  it("keeps the inputs a failed attempt read in history, and returns an input that came after it only once", async () => {
    const claimedId = await engine.addTestInput("How many Turns?");
    // Injected fault: the model provider rejects the request.
    const step = stepWith(testApp(), [modelRejected()]);
    let lateId: string | undefined;

    await engine.advance({
      ...step,
      client: {
        complete: async (request, signal) => {
          lateId = await engine.addTestInput("And how many failed?");
          return step.client.complete(request, signal);
        },
      },
    });

    await expect(engine.readTurn()).resolves.toMatchObject({ state: "failed" });
    await expect(
      readOtherTurn(engine.engineCtx, CONVERSATION_ID, turnId),
    ).resolves.toBeUndefined();
    const claimed = {
      id: claimedId,
      turnId,
      idempotencyKey: `slack-event:${claimedId}`,
    };
    const late = { id: lateId, idempotencyKey: `slack-event:${lateId}` };
    await expect(
      readInputs(engine.engineCtx, CONVERSATION_ID),
    ).resolves.toEqual([claimed, { ...late, turnId: null }]);
    // One pass sends no wake: its loop places the input at the next pass.
    expect(engine.sentWakes()).toBe(0);

    // Once the failed Turn's end work is done, the next pass places the late
    // input in a new Turn, whose request has the failed Turn's input first.
    await markEndWorkDone(engine.engineCtx, turnId);
    // Injected fault: the model provider rejects the request.
    await engine.advance(stepWith(testApp(), [modelRejected()]));

    const next = await readOtherTurn(engine.engineCtx, CONVERSATION_ID, turnId);
    expect(next).toMatchObject({ state: "failed" });
    await expect(
      readInputs(engine.engineCtx, CONVERSATION_ID),
    ).resolves.toEqual([claimed, { ...late, turnId: next!.id }]);
    await expect(
      fixture.sql.db().select({ id: juniorTurns.id }).from(juniorTurns),
    ).resolves.toHaveLength(2);
    const texts = (await modelCalls())
      .at(-1)!
      .messages.filter((message) => message.role === "user")
      .flatMap((message) => message.parts.map((part) => part.text));
    expect(texts).toEqual(["How many Turns?", "And how many failed?"]);
    await expect(engine.loadHistory()).resolves.toEqual([
      userText("How many Turns?"),
      userText("And how many failed?"),
    ]);
  });

  it("writes a failed Turn's input once when the model fails after a tool step", async () => {
    await engine.addTestInput("How many Turns?");
    const executed: string[] = [];
    const reply = sendCallReply();

    await engine.wake(
      // Injected fault: the model provider rejects the request after the
      // tool step.
      stepWith(testApp(), [reply, modelRejected()], [sendTool(executed)]),
    );

    expect(executed).toEqual(["call-1"]);
    await expect(engine.readTurn()).resolves.toMatchObject({ state: "failed" });
    await expect(engine.loadHistory()).resolves.toEqual([
      userText("How many Turns?"),
      storedReply(reply),
      expect.objectContaining({ role: "toolResult", toolCallId: "call-1" }),
    ]);
  });

  it("keeps a failed Turn's late input waiting when the process dies before it publishes", async () => {
    await engine.addTestInput("How many Turns?");
    // Injected fault: the model provider rejects the request.
    const step = stepWith(testApp(), [modelRejected()]);
    let lateId: string | undefined;

    await expect(
      engine.advance({
        ...step,
        client: {
          complete: async (request, signal) => {
            lateId = await engine.addTestInput("And how many failed?");
            // Injected fault: the process dies after the fail commit, before
            // reconcileTurn publishes anything.
            vi.spyOn(engine.engineCtx.queue, "send").mockRejectedValue(
              new Error("The process died"),
            );
            return step.client.complete(request, signal);
          },
        },
      }),
    ).rejects.toThrow("The process died");

    await expect(engine.readTurn()).resolves.toMatchObject({ state: "failed" });
    // The input waits in the fail commit, so the sweep finds it.
    await expect(
      readInputs(engine.engineCtx, CONVERSATION_ID),
    ).resolves.toContainEqual(
      expect.objectContaining({ id: lateId, turnId: null }),
    );
    expect(engine.sentWakes()).toBe(0);
  });

  it("ends the Turn as failed on the first try when a required loader throws TurnFailedError", async () => {
    await engine.addTestInput("How many Turns?");
    // Core names the loader in a new error, with this one as its cause.
    const memory = loader(
      "memory",
      () =>
        Promise.reject(
          new TurnFailedError("memory_refused", {
            failureCode: "step_failed",
          }),
        ),
      { timeoutMs: 1_000 },
    );
    const prompt = promptForEveryTurn(
      testPrompt([
        testInputs(),
        fragment("memory", {
          loader: memory,
          format: (text): FragmentMessage => ({ role: "user", content: text }),
        }),
      ]),
    );

    await engine.advance({ prompt });

    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "failed",
      endReason: "memory_refused",
      failureCode: "step_failed",
    });
  });

  it("writes nothing and drops the input when a stop lands before the step saves its prompt", async () => {
    const inputId = await engine.addTestInput("How many Turns?");
    const complete = vi.fn();

    await engine.advance({
      client: { complete },
      // A stop lands after the prompt is built, before the save.
      modelSettings: async () => {
        await stopTurns(engine.engineCtx, CONVERSATION_ID, MOVE_EVERY_INPUT);
        return MODEL;
      },
    });

    expect(complete).not.toHaveBeenCalled();
    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "cancelled",
    });
    await expect(engine.loadHistory()).resolves.toEqual([]);
    // The input stays unread on the stopped Turn, so no Turn reads it.
    await expect(findUnreadInputs(engine.engineCtx, turnId)).resolves.toEqual([
      expect.objectContaining({ inputId }),
    ]);
  });

  it("drops the inputs when every try of a step throws, and moves none", async () => {
    const inputId = await engine.addTestInput("How many Turns?");
    // Injected fault: a loader of the prompt fails each time.
    const memory = loader(
      "memory",
      () => Promise.reject(new Error("The memory store is down")),
      { timeoutMs: 1_000 },
    );
    const prompt = promptForEveryTurn(
      testPrompt([
        testInputs(),
        fragment("memory", {
          loader: memory,
          format: (text): FragmentMessage => ({ role: "user", content: text }),
        }),
      ]),
    );
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      await engine.advance({ prompt });
    }

    await engine.advance(stepWith(testApp(), []));

    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "failed",
      endReason: "attempts_exhausted",
    });
    await expect(
      readOtherTurn(engine.engineCtx, CONVERSATION_ID, turnId),
    ).resolves.toBeUndefined();
    await expect(findUnreadInputs(engine.engineCtx, turnId)).resolves.toEqual([
      expect.objectContaining({ inputId, attemptedAt: expect.any(Date) }),
    ]);
  });
});
