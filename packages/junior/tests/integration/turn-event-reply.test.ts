import { getAppContext } from "@/app/context";
// A Watch Event's Turn on the core Turn engine, from the timer heartbeat to
// the reply's send. Only the model and the reply's Delivery are fakes.
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { JsonObject } from "@earendil-works/pi-ai";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  pauseConversationDelivery,
  resumeConversationDelivery,
} from "@/chat/conversations/delivery-pause";
import { EVENT_WAIT_MS } from "@/chat/events/notification";
import { recordAutomationExecution } from "@/chat/automations/execution-stats";
import { createTimerWatch } from "@/chat/events/store";
import { runTimerWatchHeartbeat } from "@/chat/events/timers";
import { upsertIdentity } from "@/chat/identities/sql";
import {
  readScheduledAutomation,
  saveScheduledAutomation,
} from "@/chat/scheduled-automations/tasks";
import {
  juniorConversations,
  juniorTurnInbox,
  juniorTurnOutbox,
} from "@/db/schema";
import { turnInputPayloadSchema } from "@/turn-steps/input-payload";
import { modelRejected, setModelReplies } from "../fixtures/ai-emulator";
import { patchConfig } from "../fixtures/config";
import { createConversationWorkQueueTestAdapter } from "../fixtures/conversation-work";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  ACTOR,
  createTurnHarness,
  hostTurnTools,
  type TurnHarness,
} from "../fixtures/turn-harness";

// Fires a timer Watch that ACTOR set on the harness's Conversation, then runs
// its Turn once the Event batching window ends. Placement reads the window
// on the database clock, so the Event arrives a window earlier.
async function fireTimer(harness: TurnHarness, intent: string) {
  patchConfig(getAppContext(), { turnEngine: "core" });
  await createTimerWatch(getAppContext(), {
    conversationId: harness.conversationId,
    creator: { actor: ACTOR },
    toolCallId: randomUUID(),
    afterMs: 0,
    intent,
  });
  await runTimerWatchHeartbeat(harness.withAppQueue(getAppContext()), {
    nowMs: Date.now(),
    queue: createConversationWorkQueueTestAdapter(),
  });
  await harness.engineCtx.executor
    .db()
    .update(juniorTurnInbox)
    .set({
      createdAt: sql`${juniorTurnInbox.createdAt} - ${EVENT_WAIT_MS / 1000}::integer * interval '1 second'`,
    })
    .where(eq(juniorTurnInbox.conversationId, harness.conversationId));
  await harness.advanceTime(EVENT_WAIT_MS / 1000);
  await harness.runUntilIdle();
}

// The host's key of each outbox row's Destination.
async function outboxKeys(harness: TurnHarness) {
  const rows = await harness.engineCtx.executor
    .db()
    .select({ destinationKey: juniorTurnOutbox.destinationKey })
    .from(juniorTurnOutbox)
    .where(eq(juniorTurnOutbox.conversationId, harness.conversationId));
  return rows.map((row) => row.destinationKey);
}

// A harness whose Conversation is an Automation run's, on the host's tools,
// so its Turns are gated: they answer with `reply`, `noReply`, or
// `reportBlocked`.
async function automationRunHarness(): Promise<TurnHarness> {
  const harness = await createTurnHarness(getAppContext(), {
    tools: hostTurnTools(getAppContext()),
  });
  onTestFinished(() => harness.close());
  await harness.engineCtx.executor
    .db()
    .update(juniorConversations)
    .set({ kind: "automation" })
    .where(eq(juniorConversations.conversationId, harness.conversationId));
  return harness;
}

function answer(name: string, args: JsonObject) {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name, arguments: args, id: `call-${name}` }],
  });
}

describe("a Watch Event's Turn on core", () => {
  it("posts its reply to the Conversation's Slack thread", async () => {
    const harness = await createTurnHarness(getAppContext());
    onTestFinished(() => harness.close());
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "The digest is ready." }),
    ]);

    await fireTimer(harness, "Send the digest.");

    const { teamId, channelId, threadTs } = harness.location;
    expect(harness.sends()).toEqual([
      {
        text: "The digest is ready.",
        destination: { platform: "slack", teamId, channelId, threadTs },
      },
    ]);
    // Ingress keys the input's Destination, and the reply's row copies it.
    await expect(outboxKeys(harness)).resolves.toEqual([
      `slack:${teamId}:${channelId}:${threadTs}`,
    ]);
  });

  it("stores who set the Watch and the Event's task on its input", async () => {
    const harness = await createTurnHarness(getAppContext());
    onTestFinished(() => harness.close());
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Sent." }),
    ]);

    await fireTimer(harness, "Send the digest.");

    const rows = await harness.engineCtx.executor
      .db()
      .select({ payload: juniorTurnInbox.payload })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.conversationId, harness.conversationId));
    expect(
      rows.map((row) => turnInputPayloadSchema.parse(row.payload).watch),
    ).toEqual([
      {
        creator: { actor: ACTOR },
        task: expect.objectContaining({ instructions: "Send the digest." }),
      },
    ]);
  });

  describe("on a detached Conversation", () => {
    async function outboxStates(harness: TurnHarness) {
      const rows = await harness.engineCtx.executor
        .db()
        .select({ state: juniorTurnOutbox.state })
        .from(juniorTurnOutbox)
        .where(eq(juniorTurnOutbox.conversationId, harness.conversationId));
      return rows.map((row) => row.state);
    }

    it("is never posted, even after the person attaches it again", async () => {
      const harness = await createTurnHarness(getAppContext());
      onTestFinished(() => harness.close());
      await setModelReplies([
        createAssistantMessage({ type: "text", text: "Detached digest." }),
      ]);
      await pauseConversationDelivery(getAppContext(), harness.conversationId);

      await fireTimer(harness, "Send the digest.");
      await resumeConversationDelivery(getAppContext(), harness.conversationId);
      await harness.runUntilIdle();

      expect(harness.sends()).toEqual([]);
      await expect(outboxStates(harness)).resolves.toEqual(["skipped"]);
      // As main, the reply stays in the transcript.
      const messages = (await harness.events()).map((event) => event.data);
      expect(messages).toContainEqual(
        expect.objectContaining({
          type: "message",
          role: "assistant",
          text: "Detached digest.",
        }),
      );
    });

    it("posts the next Event's reply once the person attaches it again", async () => {
      const harness = await createTurnHarness(getAppContext());
      onTestFinished(() => harness.close());
      await setModelReplies([
        createAssistantMessage({ type: "text", text: "Detached digest." }),
        createAssistantMessage({ type: "text", text: "Attached digest." }),
      ]);
      await pauseConversationDelivery(getAppContext(), harness.conversationId);
      await fireTimer(harness, "Send the digest.");
      await resumeConversationDelivery(getAppContext(), harness.conversationId);

      await fireTimer(harness, "Send the next digest.");

      expect(harness.sends().map((send) => send.text)).toEqual([
        "Attached digest.",
      ]);
    });

    it("does not post the failure notice of a failed Event Turn", async () => {
      const harness = await createTurnHarness(getAppContext());
      onTestFinished(() => harness.close());
      // Injected fault: the model provider rejects the request.
      await setModelReplies([modelRejected()]);
      await pauseConversationDelivery(getAppContext(), harness.conversationId);

      await fireTimer(harness, "Send the digest.");

      expect(harness.sends()).toEqual([]);
      await expect(outboxStates(harness)).resolves.toEqual(["skipped"]);
    });

    it("never posts an Automation run's reply", async () => {
      const harness = await automationRunHarness();
      await setModelReplies([answer("reply", { text: "Detached digest." })]);
      await pauseConversationDelivery(getAppContext(), harness.conversationId);

      await fireTimer(harness, "Send the digest.");
      await resumeConversationDelivery(getAppContext(), harness.conversationId);
      await harness.runUntilIdle();

      expect(harness.sends()).toEqual([]);
      await expect(outboxStates(harness)).resolves.toEqual(["skipped"]);
      // As main, the reply stays in the transcript.
      const messages = (await harness.events()).map((event) => event.data);
      expect(messages).toContainEqual(
        expect.objectContaining({
          type: "message",
          role: "assistant",
          text: "Detached digest.",
        }),
      );
    });

    it("still posts the reply to a person's own input", async () => {
      const harness = await createTurnHarness(getAppContext());
      onTestFinished(() => harness.close());
      await setModelReplies([
        createAssistantMessage({ type: "text", text: "Here it is." }),
      ]);
      await pauseConversationDelivery(getAppContext(), harness.conversationId);

      await harness.send({ text: "Show me the digest." });
      await harness.runUntilIdle();

      expect(harness.sends().map((send) => send.text)).toEqual(["Here it is."]);
    });
  });
  describe("on an Automation run's Conversation", () => {
    it("posts its `reply` to the Conversation's Slack thread", async () => {
      const harness = await automationRunHarness();
      await setModelReplies([
        answer("reply", { text: "The digest is ready." }),
      ]);

      await fireTimer(harness, "Send the digest.");

      const { teamId, channelId, threadTs } = harness.location;
      expect(harness.sends()).toEqual([
        {
          text: "The digest is ready.",
          destination: { platform: "slack", teamId, channelId, threadTs },
        },
      ]);
      await expect(outboxKeys(harness)).resolves.toEqual([
        `slack:${teamId}:${channelId}:${threadTs}`,
      ]);
      // Compat: as main, the run's Turn succeeded with its posted reply.
      expect(
        (await harness.events()).map((event) => event.data),
      ).toContainEqual(
        expect.objectContaining({ type: "turn_completed", outcome: "success" }),
      );
    });

    it("posts nothing and blocks the Automation when it reports blocked", async () => {
      const harness = await automationRunHarness();
      const automationId = `sched_${randomUUID()}`;
      const { teamId, channelId } = harness.location;
      const destination = { platform: "slack" as const, teamId, channelId };
      const creator = await upsertIdentity(
        getAppContext(),
        getAppContext().sql,
        {
          kind: "user",
          provider: "slack",
          providerTenantId: teamId,
          providerSubjectId: "U123",
        },
      );
      await saveScheduledAutomation(getAppContext(), getAppContext().sql.db(), {
        id: automationId,
        conversationAccess: { audience: "channel", visibility: "public" },
        createdAtMs: Date.now(),
        createdBy: { slackUserId: "U123" },
        creatorIdentityId: creator.id,
        credentialMode: "system",
        destination,
        outcomes: [{ action: "send_message", destination }],
        nextRunAtMs: Date.now() + 86_400_000,
        schedule: {
          description: "Daily at noon UTC",
          kind: "recurring",
          timezone: "UTC",
          recurrence: {
            frequency: "daily",
            interval: 1,
            startDate: "2026-01-01",
            time: { hour: 12, minute: 0 },
          },
        },
        status: "active",
        task: { kind: "instruction", instruction: "Send the digest." },
        updatedAtMs: Date.now(),
      });
      await recordAutomationExecution(getAppContext(), automationId, {
        conversationId: harness.conversationId,
        executionId: `${automationId}:run`,
      });
      await setModelReplies([
        answer("reportBlocked", {
          missing: "The digest repository was archived.",
        }),
      ]);

      await fireTimer(harness, "Send the digest.");

      expect(harness.sends()).toEqual([]);
      await expect(
        readScheduledAutomation(getAppContext().sql.db(), automationId),
      ).resolves.toMatchObject({
        status: "blocked",
        statusReason: "The digest repository was archived.",
      });
    });
  });
});
