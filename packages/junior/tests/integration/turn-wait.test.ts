import { installTestClock } from "@sentry/junior-testing/clock";
import { eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished } from "vitest";
import type { ToolDefinition } from "@/core/tool";
import { stopTurns } from "@/core/turn/schedule";
import { TURN_ENDED_TOPIC, TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { clearWait } from "@/core/turn/wait";
import { compat__cancelPendingMessages } from "@/api/conversations/compat__cancel-pending";
import { juniorConversations, juniorTurnInbox } from "@/db/schema";
import { modelCalls, setModelReplies } from "../fixtures/ai-emulator";
import { patchConfig } from "../fixtures/config";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  messageTurnId,
  signInCallReply,
  storedReply,
  waitTool,
  MOVE_EVERY_INPUT,
} from "../fixtures/turn-engine";
import {
  capabilitySections,
  createTurnHarness,
  personText,
  turnContext,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const REASON = "sign-in:github";
// The host's note on the step after the wait clears.
const RESUME_NOTE = `The wait on ${REASON} cleared. Continue the work that waited for it.`;

let harness: TurnHarness;

// A tool result can ask the Turn to wait. The Turn stays open with no lease,
// blocks no other Turn, and runs on from its history when the host clears
// the reason, an input of its group joins it, or it ends at `wait_until`.
describe("a waiting Turn", () => {
  async function startHarness(tools: ToolDefinition[]) {
    harness = await createTurnHarness(testApp(), { tools });
    onTestFinished(() => harness.close());
    return harness;
  }

  /** Sends an input whose Turn calls `signIn`, and runs it until it waits. */
  async function waitForSignIn(text = "Open my PRs.") {
    const sent = await harness.send({ text });
    await harness.runUntilIdle();
    await expect(harness.turn(sent.turnId)).resolves.toMatchObject({
      state: "waiting",
      waitReasons: [REASON],
      waitKind: "tool_call",
      leaseOwner: null,
    });
    return sent;
  }

  /** The Turn ids of the Turn-ended messages that the queue delivered. */
  function endedTurnIds() {
    return harness.queue
      .delivered(TURN_ENDED_TOPIC)
      .map((message) => messageTurnId(message.payload));
  }

  it("runs the same Turn on from its history when its wait clears", async () => {
    await startHarness([waitTool(REASON)]);
    const call = signInCallReply();
    const done = createAssistantMessage({ type: "text", text: "Two PRs." });
    await setModelReplies([call, done]);
    const { turnId } = await waitForSignIn();
    await expect(modelCalls()).resolves.toHaveLength(1);
    expect(harness.sends()).toEqual([]);

    await clearWait(harness.engineCtx, {
      conversationId: harness.conversationId,
      reason: REASON,
    });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
      waitReasons: null,
      waitUntil: null,
    });
    await expect(modelCalls()).resolves.toHaveLength(2);
    await expect(harness.history()).resolves.toEqual([
      capabilitySections(),
      turnContext(),
      personText("Open my PRs."),
      storedReply(call),
      expect.objectContaining({ role: "toolResult", toolName: "signIn" }),
      expect.objectContaining({
        role: "user",
        content: [expect.objectContaining({ text: RESUME_NOTE })],
      }),
      storedReply(done),
    ]);
    expect(harness.sends()).toEqual([
      { text: "Two PRs.", destination: harness.destination },
    ]);
  });

  it("runs on after another Turn replied, with a note that its wait cleared", async () => {
    await startHarness([waitTool(REASON)]);
    await setModelReplies([
      signInCallReply(),
      createAssistantMessage({ type: "text", text: "Hi Sam." }),
      createAssistantMessage({ type: "text", text: "Two PRs." }),
    ]);
    const { turnId } = await waitForSignIn();
    await harness.send({
      text: "Hello?",
      actorIdentityId: await harness.addActor(),
    });
    await harness.runUntilIdle();

    await clearWait(harness.engineCtx, {
      conversationId: harness.conversationId,
      reason: REASON,
    });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
      resumedWaitReasons: null,
    });
    const resumed = (await modelCalls())[2]!.messages;
    expect(resumed.slice(-2)).toEqual([
      expect.objectContaining({
        role: "assistant",
        parts: [expect.objectContaining({ text: "Hi Sam." })],
      }),
      expect.objectContaining({
        role: "user",
        parts: [
          expect.objectContaining({
            text: RESUME_NOTE,
          }),
        ],
      }),
    ]);
    expect(harness.sends()).toEqual([
      { text: "Hi Sam.", destination: harness.destination },
      { text: "Two PRs.", destination: harness.destination },
    ]);
  });

  it("runs another person's input while a Turn waits", async () => {
    await startHarness([waitTool(REASON)]);
    await setModelReplies([
      signInCallReply(),
      createAssistantMessage({ type: "text", text: "Hi Sam." }),
    ]);
    const { turnId: waitingId } = await waitForSignIn();

    const other = await harness.send({
      text: "Hello?",
      actorIdentityId: await harness.addActor(),
    });
    await harness.runUntilIdle();

    expect(other.turnId).not.toBe(waitingId);
    await expect(harness.turn(other.turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(harness.turn(waitingId)).resolves.toMatchObject({
      state: "waiting",
    });
    expect(harness.sends()).toEqual([
      { text: "Hi Sam.", destination: harness.destination },
    ]);
  });

  it("stays working when a cancel drops another person's input while a Turn waits", async () => {
    const reason = "job:build";
    await startHarness([waitTool(reason)]);
    await setModelReplies([signInCallReply("call-1", reason)]);
    const { turnId: waitingId } = await harness.send({ text: "Build it." });
    await harness.runUntilIdle();
    await expect(harness.turn(waitingId)).resolves.toMatchObject({
      state: "waiting",
    });
    const db = testApp().sql.db();
    const conversation = eq(
      juniorConversations.conversationId,
      harness.conversationId,
    );
    // As main, a wait that is not a sign-in leaves the Conversation working.
    await db
      .update(juniorConversations)
      .set({ status: "working" })
      .where(conversation);
    await harness.send({
      text: "Hello?",
      actorIdentityId: await harness.addActor(),
    });

    const { cancelledInboundMessageIds } = await compat__cancelPendingMessages(
      patchConfig(testApp(), { turnEngine: "core" }),
      { conversationId: harness.conversationId },
    );

    expect(cancelledInboundMessageIds).toHaveLength(1);
    const [row] = await db
      .select({ status: juniorConversations.status })
      .from(juniorConversations)
      .where(conversation);
    expect(row).toEqual({ status: "working" });
  });

  it("wakes when an input of its group joins it, and the model reads it", async () => {
    await startHarness([waitTool(REASON)]);
    const call = signInCallReply();
    const done = createAssistantMessage({ type: "text", text: "Two PRs." });
    await setModelReplies([call, done]);
    const { turnId } = await waitForSignIn();

    const joined = await harness.send({ text: "I signed in." });
    await harness.runUntilIdle();

    expect(joined.turnId).toBe(turnId);
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(harness.history()).resolves.toEqual([
      capabilitySections(),
      turnContext(),
      personText("Open my PRs."),
      storedReply(call),
      expect.objectContaining({ role: "toolResult", toolName: "signIn" }),
      turnContext(),
      personText("I signed in."),
      storedReply(done),
    ]);
  });

  it("queues instead of waiting when its reason clears before the commit", async () => {
    await startHarness([
      waitTool(REASON, {
        onCall: () =>
          clearWait(harness.engineCtx, {
            conversationId: harness.conversationId,
            reason: REASON,
          }),
      }),
    ]);
    await setModelReplies([
      signInCallReply(),
      createAssistantMessage({ type: "text", text: "Two PRs." }),
    ]);
    const { turnId } = await harness.send({ text: "Open my PRs." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
      clearedWaitReasons: null,
      resumedWaitReasons: null,
    });
    const calls = await modelCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.messages.at(-1)).toEqual(
      expect.objectContaining({
        role: "user",
        parts: [expect.objectContaining({ text: RESUME_NOTE })],
      }),
    );
  });

  it("keeps a clear from an earlier step for a later step that asks to wait", async () => {
    const lookup: ToolDefinition = {
      name: "lookup",
      description: "Looks up the PRs.",
      parameters: { type: "object", properties: {} },
      replay: "safe",
      execute: async () => {
        await clearWait(harness.engineCtx, {
          conversationId: harness.conversationId,
          reason: REASON,
        });
        return { content: [{ type: "text", text: "Two PRs." }] };
      },
    };
    await startHarness([lookup, waitTool(REASON)]);
    await setModelReplies([
      createAssistantMessage({
        type: "toolCalls",
        calls: [{ name: "lookup", arguments: {}, id: "call-1" }],
      }),
      signInCallReply("call-2"),
      createAssistantMessage({ type: "text", text: "Two PRs." }),
    ]);
    const { turnId } = await harness.send({ text: "Open my PRs." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
      clearedWaitReasons: null,
    });
    const calls = await modelCalls();
    expect(calls).toHaveLength(3);
    expect(calls[2]!.messages.at(-1)).toEqual(
      expect.objectContaining({
        role: "user",
        parts: [expect.objectContaining({ text: RESUME_NOTE })],
      }),
    );
  });

  it("waits after its tool calls when another person's input replaces it, and resumes after that person's Turn", async () => {
    let replacing: Awaited<ReturnType<TurnHarness["send"]>> | undefined;
    await startHarness([
      waitTool(REASON, {
        onCall: async () => {
          replacing ??= await harness.send({
            text: "Stop, look at mine.",
            actorIdentityId: await harness.addActor(),
          });
        },
      }),
    ]);
    await setModelReplies([
      signInCallReply(),
      createAssistantMessage({ type: "text", text: "Hi Sam." }),
      createAssistantMessage({ type: "text", text: "Your PRs." }),
    ]);
    const { turnId } = await harness.send({ text: "Open my PRs." });

    await harness.runUntilIdle();

    // As main parks the Turn for sign-in and gives the newer input its own
    // Turn (src/chat/providers/slack/turn.ts:607-622).
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "waiting",
      waitReasons: [REASON],
    });
    await expect(harness.turn(replacing!.turnId)).resolves.toMatchObject({
      state: "completed",
    });

    await clearWait(harness.engineCtx, {
      conversationId: harness.conversationId,
      reason: REASON,
    });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(harness.sends()).toEqual([
      { text: "Hi Sam.", destination: harness.destination },
      { text: "Your PRs.", destination: harness.destination },
    ]);
  });

  it("queues a step in flight that asks to wait on a reason that cleared while another Turn waited on it", async () => {
    let calls = 0;
    await startHarness([
      waitTool(REASON, {
        // The second call clears the reason before its own step commits.
        onCall: async () => {
          calls += 1;
          if (calls !== 2) return;
          await clearWait(harness.engineCtx, {
            conversationId: harness.conversationId,
            reason: REASON,
          });
        },
      }),
    ]);
    await setModelReplies([
      signInCallReply(),
      signInCallReply("call-2"),
      createAssistantMessage({ type: "text", text: "Your PRs, Sam." }),
      createAssistantMessage({ type: "text", text: "Two PRs." }),
    ]);
    const { turnId } = await waitForSignIn();

    const sam = await harness.send({
      text: "Open mine too.",
      actorIdentityId: await harness.addActor(),
    });
    await harness.runUntilIdle();

    await expect(harness.turn(sam.turnId)).resolves.toMatchObject({
      state: "completed",
      clearedWaitReasons: null,
    });
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(harness.sends()).toEqual([
      { text: "Your PRs, Sam.", destination: harness.destination },
      { text: "Two PRs.", destination: harness.destination },
    ]);
  });

  it("ends cancelled when the Conversation stops", async () => {
    await startHarness([waitTool(REASON)]);
    await setModelReplies([signInCallReply()]);
    const { turnId } = await waitForSignIn();

    const stopped = await stopTurns(
      harness.engineCtx,
      harness.conversationId,
      MOVE_EVERY_INPUT,
    );
    await harness.runUntilIdle();

    expect(stopped.turnIds).toEqual([turnId]);
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
      waitReasons: null,
      waitUntil: null,
    });
    expect(endedTurnIds()).toContain(turnId);
  });

  it("ends an older Turn that waits on the same reason", async () => {
    await startHarness([waitTool(REASON)]);
    await setModelReplies([signInCallReply(), signInCallReply("call-2")]);
    const { turnId: olderId } = await waitForSignIn();

    const newer = await harness.send({
      text: "Open mine too.",
      actorIdentityId: await harness.addActor(),
    });
    await harness.runUntilIdle();

    await expect(harness.turn(newer.turnId)).resolves.toMatchObject({
      state: "waiting",
    });
    await expect(harness.turn(olderId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "superseded",
      waitReasons: null,
    });
    expect(endedTurnIds()).toEqual([olderId]);
  });

  it("ends cancelled at its wait_until with the wake that its wait sent", async () => {
    // A host clock ahead of Postgres must not keep the wait open past its wake.
    const clock = installTestClock();
    clock.set(clock.realNow() + 5_000);
    await startHarness([waitTool(REASON)]);
    await setModelReplies([signInCallReply()]);
    const { turnId } = await waitForSignIn();
    expect(harness.queue.pending(TURN_WAKE_TOPIC)).toEqual([
      expect.objectContaining({
        due: false,
        idempotencyKey: expect.stringMatching(/^wait:/),
      }),
    ]);

    await harness.advanceTime(600);
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "wait_expired",
      waitReasons: null,
    });
  });

  it("queues behind the running Turn when its wait clears, and takes its person's next input", async () => {
    const samWait = "sign-in:sam";
    const sam = { actorIdentityId: "" };
    let samInput: Awaited<ReturnType<TurnHarness["append"]>> | undefined;
    // Runs in the person's resumed Turn: Sam signs in and writes again.
    const signedIn: ToolDefinition = {
      name: "signedIn",
      description: "Sam signed in.",
      parameters: { type: "object", properties: {} },
      replay: "never",
      execute: async () => {
        await clearWait(harness.engineCtx, {
          conversationId: harness.conversationId,
          reason: samWait,
        });
        samInput = await harness.append({ text: "Signed in.", ...sam });
        return { content: [{ type: "text", text: "ok" }] };
      },
    };
    await startHarness([waitTool(REASON), signedIn]);
    sam.actorIdentityId = await harness.addActor();
    await setModelReplies([
      signInCallReply("call-1", samWait),
      signInCallReply("call-2"),
      createAssistantMessage({
        type: "toolCalls",
        calls: [{ name: "signedIn", arguments: {}, id: "call-3" }],
      }),
      createAssistantMessage({ type: "text", text: "Two PRs." }),
      createAssistantMessage({ type: "text", text: "Hi Sam." }),
    ]);
    const samTurn = await harness.send({ text: "Open Sam's PRs.", ...sam });
    await harness.runUntilIdle();
    const { turnId } = await waitForSignIn();

    await clearWait(harness.engineCtx, {
      conversationId: harness.conversationId,
      reason: REASON,
    });
    await harness.runUntilIdle();

    // Sam's Turn waited longer, but it queues behind the running Turn, which
    // it does not supersede, and Sam's new input joins it.
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(harness.turn(samTurn.turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(harness.inputTurn(samInput!)).resolves.toBe(samTurn.turnId);
    expect(harness.sends()).toEqual([
      { text: "Two PRs.", destination: harness.destination },
      { text: "Hi Sam.", destination: harness.destination },
    ]);
  });

  /** Starts a harness whose steps wait before their request until sign-in. */
  async function startEarlyWaitHarness() {
    const signIn = { done: false };
    harness = await createTurnHarness(testApp(), {
      tools: () =>
        Promise.resolve({
          definitions: [],
          onSilentEnd: () => Promise.resolve([]),
          waitBeforeRequest: () =>
            Promise.resolve(
              signIn.done
                ? undefined
                : { reasons: [REASON], untilMs: Date.now() + 60_000 },
            ),
          afterReply: () => Promise.resolve([]),
          close: () => {},
        }),
    });
    onTestFinished(() => harness.close());
    return signIn;
  }

  /** When the input's inbox row dropped, if it did. */
  async function droppedAt(inputId: string) {
    const [row] = await harness.engineCtx.executor
      .db()
      .select({ droppedAt: juniorTurnInbox.droppedAt })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.id, inputId));
    return row?.droppedAt ?? null;
  }

  // As main's paused Turn, nothing answers the unread input of a Turn that
  // waited before its request, and no later Turn reads it. The MCP sign-in
  // parity case covers its `wait_until`.
  it("drops the unread input of a Turn that waited before its request, when a newer wait ends it", async () => {
    await startEarlyWaitHarness();
    const older = await harness.send({ text: "Open my PRs." });
    await harness.runUntilIdle();

    const newer = await harness.send({
      text: "Open mine too.",
      actorIdentityId: await harness.addActor(),
    });
    await harness.runUntilIdle();

    await expect(harness.turn(older.turnId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "superseded",
    });
    expect(await droppedAt(older.inputId)).toBeInstanceOf(Date);
    expect(await droppedAt(newer.inputId)).toBeNull();
  });

  // A Turn that waits before its request takes no input, so the same
  // person's next input runs as its own Turn, and its wait ends the older one.
  it("runs the same person's input as its own Turn, whose wait ends the older Turn that waited before its request", async () => {
    await startEarlyWaitHarness();
    const older = await harness.send({ text: "Open my PRs." });
    await harness.runUntilIdle();
    await expect(harness.turn(older.turnId)).resolves.toMatchObject({
      state: "waiting",
      waitKind: "before_request",
    });

    const newer = await harness.send({ text: "And my issues?" });
    await harness.runUntilIdle();

    expect(newer.turnId).not.toBe(older.turnId);
    await expect(harness.turn(newer.turnId)).resolves.toMatchObject({
      state: "waiting",
      waitReasons: [REASON],
      waitKind: "before_request",
    });
    await expect(harness.turn(older.turnId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "superseded",
      waitKind: null,
    });
    expect(await droppedAt(older.inputId)).toBeInstanceOf(Date);
    expect(await droppedAt(newer.inputId)).toBeNull();
  });
});
