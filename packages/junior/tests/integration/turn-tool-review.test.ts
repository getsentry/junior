import type { AppContext } from "@/app/context";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it, onTestFinished } from "vitest";
import { getDispatchConversationId } from "@/chat/agent-dispatch/store";
import { buildAgentDispatchInboundMessage } from "@/chat/agent-dispatch/work";
import { bindScheduledAutomationCredentialSubject } from "@/chat/credentials/subject";
import { EVENT_MAX_WAIT_MS } from "@/chat/task-execution/mailbox-turn";
import { createTimerWatch } from "@/chat/events/store";
import { runTimerWatchHeartbeat } from "@/chat/events/timers";
import type { WatchCreator } from "@/chat/events/watch-creator";
import { appendAndEnqueueInboundMessage } from "@/chat/task-execution/store";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { juniorConversations, juniorTurnInbox } from "@/db/schema";
import { turnToolHooks } from "@/turn-steps/tool-hooks";
import { findTurnRequester } from "@/turn-steps/requester";
import { createTurnToolReview } from "@/turn-steps/tool-review";
import { setModelReplies } from "../fixtures/ai-emulator";
import { createAgentDispatchTestRecord } from "../fixtures/agent-dispatch";
import { patchConfig } from "../fixtures/config";
import { createConversationWorkQueueTestAdapter } from "../fixtures/conversation-work";
import {
  DENIED_REASON,
  mockAgentGuardianModel,
  mockGuardianModel,
} from "../fixtures/guardian-model";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  ACTOR,
  createTurnHarness,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { sendTool } from "../fixtures/turn-engine";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

// Action review of a core Turn's tool calls, through the host's tool hooks
// and main's Guardian. Only Guardian's model is a fake.

const EMPTY_INPUT = { type: "object", properties: {} } as const;

/**
 * Starts a harness whose steps give the model `send`, which needs review,
 * `note`, a read-only tool that main's `auto` mode skips, and `bash`, which
 * only the agent Guardian reviews. Returns the calls that ran.
 */
async function startHarness(appContext: AppContext, conversationId?: string) {
  const executed: string[] = [];
  const app = appContext;
  const harness = await createTurnHarness(appContext, {
    conversationId,
    tools: async (turn, _inputs, wake) => ({
      definitions: [
        sendTool(executed),
        { ...sendTool(executed), name: "note" },
        { ...sendTool(executed), name: "bash" },
      ],
      hooks: turnToolHooks({
        limits: app.config.bot,
        gated: false,
        ctx: { executor: appContext.sql },
        turnId: turn.turnId,
        recordStart: async () => {},
        review: await createTurnToolReview(
          { executor: appContext.sql, app },
          turn,
          wake,
          await findTurnRequester(
            { app: appContext, executor: appContext.sql },
            turn,
          ),
          () => undefined,
        ),
        tools: new Map<string, AnyToolDefinition>([
          [
            "send",
            {
              description: "Sends a message.",
              inputSchema: EMPTY_INPUT,
              approvalMode: "review",
            },
          ],
          [
            "note",
            {
              description: "Notes.",
              inputSchema: EMPTY_INPUT,
              approvalMode: "auto",
              annotations: { readOnlyHint: true },
            },
          ],
          [
            "bash",
            { description: "Runs a command.", inputSchema: EMPTY_INPUT },
          ],
        ]),
        prepareCall: async (call, tool) => ({
          toolName: call.name,
          tool,
          input: call.arguments,
        }),
        routes: {
          catalogTools: {},
          modelToolNames: new Set(["send", "note", "bash"]),
          scriptTools: {},
        },
        workspace: { writeFiles: async () => {} },
      }),
      onSilentEnd: () => Promise.resolve([]),
      waitBeforeRequest: () => Promise.resolve(undefined),
      afterReply: () => Promise.resolve([]),
      close: () => {},
    }),
  });
  onTestFinished(() => harness.close());
  return { harness, executed };
}

// The person who set a timer Watch, or made an Automation run in creator
// mode, and whose credentials its Turn may use.
const CREATOR_ID = "U777";

// Fires a timer Watch that CREATOR_ID set, through the heartbeat on the core
// Turn engine. `creator` is who set it, as the Watch tools save it.
async function fireTimer(
  base: AppContext,
  harness: TurnHarness,
  creator?: WatchCreator,
): Promise<AppContext> {
  const app = patchConfig(base, { turnEngine: "core" });
  await createTimerWatch(app, {
    conversationId: harness.conversationId,
    creator,
    creatorUserId: CREATOR_ID,
    toolCallId: randomUUID(),
    afterMs: 0,
    intent: "Send the digest.",
  });
  await runTimerWatchHeartbeat(harness.withAppQueue(app), {
    nowMs: Date.now(),
    queue: createConversationWorkQueueTestAdapter(),
  });
  return app;
}

// Runs the waiting Events once their batching window ends. Placement reads
// the window on the database clock, so the Events arrive the longest window
// earlier, and the queue delivers the hold's wake.
async function runAfterEventWindow(harness: TurnHarness) {
  await harness.engineCtx.executor
    .db()
    .update(juniorTurnInbox)
    .set({
      createdAt: sql`${juniorTurnInbox.createdAt} - ${EVENT_MAX_WAIT_MS / 1000}::integer * interval '1 second'`,
    })
    .where(eq(juniorTurnInbox.conversationId, harness.conversationId));
  await harness.advanceTime(EVENT_MAX_WAIT_MS / 1000);
  await harness.runUntilIdle();
}

// Turns on the agent Guardian, and answers each of its model requests with
// `none`, which allows the action. Returns the app with it on, and the
// action of each request.
function useAgentGuardian(base: AppContext): {
  app: AppContext;
  reviews: string[];
} {
  const app = patchConfig(base, {
    experimental: {
      ...base.config.experimental,
      "guardian-agent": true,
    },
  });
  const reviews = mockAgentGuardianModel();
  return { app, reviews };
}

/** A model reply that calls `name` once, as `id`. */
function callReply(name: string, id: string) {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name, arguments: {}, id }],
  });
}

describe("core Turn tool review", () => {
  it("runs a call that Guardian allows, and saves its result", async () => {
    const { harness, executed } = await startHarness(testApp());
    const guardian = mockGuardianModel(["allow"]);
    await setModelReplies([
      callReply("send", "call-1"),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);
    const { turnId } = await harness.send({ text: "Send it." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(executed).toEqual(["call-1"]);
    // The facts that Junior gives Guardian come from the Turn.
    expect(guardian).toEqual([
      expect.objectContaining({
        context: {
          actor: ACTOR,
          conversationId: harness.conversationId,
          credential: { actor: { type: "user", userId: ACTOR.userId } },
          // The Slack channel, with no thread, as on main.
          destination: {
            ...harness.destination,
            threadTs: undefined,
          },
          source: expect.objectContaining({ kind: "slack" }),
          userIntent: "Send it.",
        },
      }),
    ]);
    expect(await harness.history()).toContainEqual(
      expect.objectContaining({
        role: "toolResult",
        toolCallId: "call-1",
        isError: false,
        content: [{ type: "text", text: "sent" }],
      }),
    );
  });

  it("does not run a denied call, tells the model why, and records the decision", async () => {
    const { harness, executed } = await startHarness(testApp());
    mockGuardianModel(["deny"]);
    await setModelReplies([
      callReply("send", "call-1"),
      createAssistantMessage({ type: "text", text: "I can't." }),
    ]);
    const { turnId } = await harness.send({ text: "Send it." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(executed).toEqual([]);
    expect(await harness.history()).toContainEqual(
      expect.objectContaining({
        role: "toolResult",
        toolCallId: "call-1",
        isError: true,
        content: [
          {
            type: "text",
            text: expect.stringMatching(
              new RegExp(
                `^This action was rejected due to unacceptable risk\\.\\n[^]*\\nReason: ${DENIED_REASON.replace(".", "\\.")}$`,
              ),
            ),
          },
        ],
      }),
    );
    expect(
      (await harness.events())
        .map((event) => event.data)
        .filter((data) => data.type === "guardian_action_reviewed"),
    ).toEqual([
      expect.objectContaining({
        turnId,
        toolCallId: "call-1",
        toolName: "send",
        decision: "deny",
        rule: "data_exposure",
        reason: DENIED_REASON,
      }),
    ]);
  });

  it("shows Guardian a rejection that an earlier step of the Turn saved", async () => {
    const { harness, executed } = await startHarness(testApp());
    const guardian = mockGuardianModel(["deny", "allow"]);
    await setModelReplies([
      callReply("send", "call-1"),
      callReply("send", "call-2"),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);
    await harness.send({ text: "Send it." });

    await harness.runUntilIdle();

    expect(executed).toEqual(["call-2"]);
    expect(guardian).toEqual([
      expect.not.objectContaining({ priorRejectedActions: expect.anything() }),
      expect.objectContaining({
        priorRejectedActions: [
          expect.objectContaining({ decision: "deny", reason: DENIED_REASON }),
        ],
      }),
    ]);
  });

  it("fails the Turn with no retry when review cannot run", async () => {
    const { harness, executed } = await startHarness(testApp());
    mockGuardianModel(["unavailable"]);
    await setModelReplies([callReply("send", "call-1")]);
    const { turnId } = await harness.send({ text: "Send it." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
      failureCode: "step_failed",
      failureReason: "action_review_unavailable",
      attempts: 1,
    });
    expect(harness.sends()).toEqual([
      expect.objectContaining({
        text: expect.stringContaining("used for action review"),
      }),
    ]);
    expect(executed).toEqual([]);
    expect(harness.queue.pending(TURN_WAKE_TOPIC)).toEqual([]);
  });

  it("shows Guardian the creator of a timer Watch as the credential subject", async () => {
    const { harness, executed } = await startHarness(testApp());
    const guardian = mockGuardianModel(["allow"]);
    await setModelReplies([
      callReply("send", "call-1"),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);

    await fireTimer(testApp(), harness);
    await runAfterEventWindow(harness);

    expect(executed).toEqual(["call-1"]);
    expect(guardian).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          actor: { platform: "system", name: "event" },
          credential: {
            actor: { platform: "system", name: "event" },
            subject: {
              allowedWhen: "timer-watch",
              type: "user",
              userId: CREATOR_ID,
            },
          },
        }),
      }),
    ]);
  });

  it("gives a timer Turn no credential subject when one of its Events no longer verifies", async () => {
    const { harness } = await startHarness(testApp());
    const guardian = mockGuardianModel(["allow"]);
    await setModelReplies([
      callReply("send", "call-1"),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);
    const core = await fireTimer(testApp(), harness);
    // The secret changes after the first timer's intake, so its subject no
    // longer verifies. The second timer's subject does.
    const rotated = patchConfig(core, {
      secrets: { ...core.config.secrets, juniorSecret: "rotated" },
    });
    await fireTimer(rotated, harness);

    await runAfterEventWindow(harness);

    // Both Events are in the one Turn.
    const rows = await harness.engineCtx.executor
      .db()
      .select({ turnId: juniorTurnInbox.turnId })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.conversationId, harness.conversationId));
    expect(rows).toEqual([
      { turnId: expect.any(String) },
      { turnId: rows[0]?.turnId },
    ]);
    expect(guardian).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          credential: { actor: { platform: "system", name: "event" } },
        }),
      }),
    ]);
  });

  it("shows Guardian the creator of a creator-mode Automation run as the credential subject", async () => {
    const dispatch = await createAgentDispatchTestRecord(
      testApp(),
      `creator-run-${randomUUID()}`,
      bindScheduledAutomationCredentialSubject(testApp(), {
        plugin: "scheduler",
        subject: {
          type: "user",
          userId: CREATOR_ID,
          allowedWhen: "scheduled-automation",
          taskId: "sched_digest",
        },
      }),
    );
    const { harness, executed } = await startHarness(
      testApp(),
      getDispatchConversationId(dispatch),
    );
    const guardian = mockGuardianModel(["allow"]);
    await setModelReplies([
      callReply("send", "call-1"),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);
    const app = patchConfig(testApp(), { turnEngine: "core" });

    // The run's mailbox send. The harness made its Conversation.
    await appendAndEnqueueInboundMessage(harness.withAppQueue(app), {
      message: buildAgentDispatchInboundMessage(dispatch),
      queue: createConversationWorkQueueTestAdapter(),
      state: app.state,
    });
    await harness.runUntilIdle();

    expect(executed).toEqual(["call-1"]);
    expect(guardian).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          actor: { platform: "system", name: "scheduler" },
          credential: {
            actor: { platform: "system", name: "scheduler" },
            subject: {
              allowedWhen: "scheduled-automation",
              taskId: "sched_digest",
              type: "user",
              userId: CREATOR_ID,
            },
          },
        }),
      }),
    ]);
  });

  it("runs a read-only call with no Guardian review", async () => {
    const { harness, executed } = await startHarness(testApp());
    const guardian = mockGuardianModel([]);
    await setModelReplies([
      callReply("note", "call-1"),
      createAssistantMessage({ type: "text", text: "Noted." }),
    ]);
    const { turnId } = await harness.send({ text: "Note it." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(executed).toEqual(["call-1"]);
    expect(guardian).toEqual([]);
  });

  it("runs a shell command with no review while the agent Guardian is off", async () => {
    const { harness, executed } = await startHarness(testApp());
    const guardian = mockGuardianModel([]);
    await setModelReplies([
      callReply("bash", "call-1"),
      createAssistantMessage({ type: "text", text: "Ran it." }),
    ]);
    const { turnId } = await harness.send({ text: "Run it." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(executed).toEqual(["call-1"]);
    expect(guardian).toEqual([]);
  });

  it("has the agent Guardian review each call, shell commands too, while it is on", async () => {
    const { app, reviews } = useAgentGuardian(testApp());
    const { harness, executed } = await startHarness(app);
    await setModelReplies([
      callReply("bash", "call-1"),
      callReply("send", "call-2"),
      createAssistantMessage({ type: "text", text: "Done." }),
    ]);
    const { turnId } = await harness.send({ text: "Run it, then send it." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(executed).toEqual(["call-1", "call-2"]);
    expect(reviews).toHaveLength(2);
  });

  it("tells Guardian that a Lead's Turn is a Lead's", async () => {
    const { harness } = await startHarness(testApp());
    await testApp()
      .sql.db()
      .update(juniorConversations)
      .set({ kind: "lead" })
      .where(eq(juniorConversations.conversationId, harness.conversationId));
    const guardian = mockGuardianModel(["allow"]);
    await setModelReplies([
      callReply("send", "call-1"),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);

    await harness.send({ text: "Send it." });
    await harness.runUntilIdle();

    expect(guardian).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({ lead: true }),
      }),
    ]);
  });

  it("shows Guardian a child's earlier parent tasks as the requester's", async () => {
    const { app, reviews } = useAgentGuardian(testApp());
    const { harness, executed } = await startHarness(app);
    const parentMessage = {
      source: {
        kind: "parent_message",
        parentConversationId: await harness.addParent(),
      },
      destination: null,
    } as const;
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Checked." }),
      callReply("send", "call-1"),
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);

    await harness.send({ text: "Check the digest.", ...parentMessage });
    await harness.runUntilIdle();
    await harness.send({ text: "Now send it.", ...parentMessage });
    await harness.runUntilIdle();

    expect(executed).toEqual(["call-1"]);
    // As on main, the earlier task authorizes, though the parent's Turn
    // ran as a person's Actor.
    expect(reviews).toEqual([
      expect.stringContaining("[instruction] Check the digest."),
    ]);
  });

  describe("of an Event Turn with the agent Guardian", () => {
    const WATCH_INTENT = "Watch intent: Send the digest.";
    const ASK = "Remind me to send the digest.";

    // ACTOR asks for the Watch in a Turn of their own, then its timer fires.
    async function watchTurn(...creators: Array<WatchCreator | undefined>) {
      const { app, reviews } = useAgentGuardian(testApp());
      const { harness, executed } = await startHarness(app);
      await setModelReplies([
        createAssistantMessage({ type: "text", text: "I will." }),
        callReply("send", "call-1"),
        createAssistantMessage({ type: "text", text: "Sent." }),
      ]);
      await harness.send({ text: ASK });
      await harness.runUntilIdle();
      for (const creator of creators) {
        await fireTimer(app, harness, creator);
      }
      await runAfterEventWindow(harness);
      expect(executed).toEqual(["call-1"]);
      expect(reviews).toHaveLength(1);
      return reviews[0]!;
    }

    it("shows Guardian the Watch and its creator's messages", async () => {
      const review = await watchTurn({ actor: ACTOR });

      expect(review).toContain(WATCH_INTENT);
      expect(review).toContain(ASK);
    });

    it("shows no Watch when its Events have different creators", async () => {
      const review = await watchTurn(
        { actor: ACTOR },
        { actor: { ...ACTOR, userId: "U999" } },
      );

      expect(review).not.toContain(WATCH_INTENT);
      expect(review).not.toContain(ASK);
    });

    it("shows no Watch when one of its Events has no creator", async () => {
      const review = await watchTurn({ actor: ACTOR }, undefined);

      expect(review).not.toContain(WATCH_INTENT);
    });
  });
});
