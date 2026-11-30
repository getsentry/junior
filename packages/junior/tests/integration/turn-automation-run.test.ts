import { getAppContext } from "@/app/context";
// An Automation run's Turn on the core Turn engine, from its dispatch to the
// end of its Turn. Only the model and the reply's Delivery are fakes.
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { JsonObject } from "@earendil-works/pi-ai";
import type { TaskOutcome } from "@sentry/junior-plugin-api";
import { describe, expect, it, onTestFinished } from "vitest";
import { getDispatchConversationId } from "@/chat/agent-dispatch/store";
import { enqueueAgentDispatch } from "@/chat/agent-dispatch/work";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { DeliveryRetryableError } from "@/delivery/deliver";
import { juniorTurnOutbox } from "@/db/schema";
import { setModelReplies } from "../fixtures/ai-emulator";
import {
  agentDispatchTestDestination,
  createAgentDispatchTestRecord,
} from "../fixtures/agent-dispatch";
import { patchConfig } from "../fixtures/config";
import { createConversationWorkQueueTestAdapter } from "../fixtures/conversation-work";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  createTurnHarness,
  hostTurnTools,
  type TurnHarness,
} from "../fixtures/turn-harness";

const DIGEST_THREAD = {
  platform: "slack",
  teamId: "T123",
  channelId: "C111",
  threadTs: "1700000000.000100",
} as const;
const DIGEST_CHANNEL = {
  platform: "slack",
  teamId: "T123",
  channelId: "C222",
} as const;

function sendMessage(destination: TaskOutcome["destination"]): TaskOutcome {
  return { action: "send_message", destination };
}

// Runs a dispatch whose Turn answers with `reply`, and returns its
// Conversation.
async function runDispatch(
  harness: TurnHarness,
  outcomes: TaskOutcome[] | undefined,
): Promise<string> {
  patchConfig(getAppContext(), { turnEngine: "core" });
  await setModelReplies([
    createAssistantMessage({
      type: "toolCalls",
      calls: [
        {
          name: "reply",
          arguments: { text: "The digest." } satisfies JsonObject,
          id: "call-reply",
        },
      ],
    }),
  ]);
  const dispatch = await createAgentDispatchTestRecord(
    getAppContext(),
    randomUUID(),
    undefined,
    undefined,
    undefined,
    undefined,
    outcomes,
  );
  await enqueueAgentDispatch(harness.withAppQueue(getAppContext()), dispatch, {
    queue: createConversationWorkQueueTestAdapter(),
  });
  await harness.runUntilIdle();
  return getDispatchConversationId(dispatch);
}

async function outboxStates(conversationId: string) {
  const rows = await getAppContext()
    .sql.db()
    .select({
      destinationKey: juniorTurnOutbox.destinationKey,
      state: juniorTurnOutbox.state,
    })
    .from(juniorTurnOutbox)
    .where(eq(juniorTurnOutbox.conversationId, conversationId));
  return rows.sort((a, b) =>
    (a.destinationKey ?? "").localeCompare(b.destinationKey ?? ""),
  );
}

async function replyMessages(conversationId: string) {
  const history = await createSqlConversationEventStore(
    getAppContext().sql,
    getAppContext().state,
  ).loadCurrentHistory(conversationId);
  return history.flatMap(({ data }) =>
    data.type === "message" && data.role === "assistant" ? [data] : [],
  );
}

describe("an Automation run's dispatch Turn on core", () => {
  async function harness() {
    const created = await createTurnHarness(getAppContext(), {
      tools: hostTurnTools(getAppContext()),
    });
    onTestFinished(() => created.close());
    return created;
  }

  it("does not post its final text", async () => {
    const run = await harness();
    patchConfig(getAppContext(), { turnEngine: "core" });
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Digest posted." }),
    ]);
    const dispatch = await createAgentDispatchTestRecord(
      getAppContext(),
      randomUUID(),
    );

    await enqueueAgentDispatch(run.withAppQueue(getAppContext()), dispatch, {
      queue: createConversationWorkQueueTestAdapter(),
    });
    await run.runUntilIdle();

    expect(run.sends()).toEqual([]);
  });

  it("posts its `reply` to each outcome and writes one message", async () => {
    const run = await harness();

    const conversationId = await runDispatch(run, [
      sendMessage(DIGEST_THREAD),
      sendMessage(DIGEST_CHANNEL),
    ]);

    expect(run.sends()).toEqual([
      { text: "The digest.", destination: DIGEST_THREAD },
      { text: "The digest.", destination: DIGEST_CHANNEL },
    ]);
    // Compat: as main, one message, with the last outcome's post.
    await expect(replyMessages(conversationId)).resolves.toEqual([
      expect.objectContaining({
        text: "The digest.",
        meta: expect.objectContaining({ slackTs: "message-2" }),
      }),
    ]);
  });

  it("posts once to two outcomes in the same thread", async () => {
    const run = await harness();

    await runDispatch(run, [
      sendMessage(DIGEST_THREAD),
      sendMessage({ ...DIGEST_THREAD }),
    ]);

    expect(run.sends()).toEqual([
      { text: "The digest.", destination: DIGEST_THREAD },
    ]);
  });

  it("still posts to the other outcomes when one post fails", async () => {
    const run = await harness();
    run.failNextSend(new Error("channel_not_found"));

    const conversationId = await runDispatch(run, [
      sendMessage(DIGEST_THREAD),
      sendMessage(DIGEST_CHANNEL),
    ]);

    expect(run.sends().map((send) => send.destination)).toEqual([
      DIGEST_THREAD,
      DIGEST_CHANNEL,
    ]);
    await expect(outboxStates(conversationId)).resolves.toEqual([
      { destinationKey: "slack:T123:C111:1700000000.000100", state: "failed" },
      { destinationKey: "slack:T123:C222:", state: "sent" },
    ]);
    await expect(replyMessages(conversationId)).resolves.toEqual([
      expect.objectContaining({
        meta: expect.objectContaining({ slackTs: "message-2" }),
      }),
    ]);
  });

  it("posts to the other outcomes while one outcome's post waits for its retry", async () => {
    const run = await harness();
    run.failNextSend(new DeliveryRetryableError("Slack is unavailable"));

    const conversationId = await runDispatch(run, [
      sendMessage(DIGEST_THREAD),
      sendMessage(DIGEST_CHANNEL),
    ]);

    await expect(outboxStates(conversationId)).resolves.toEqual([
      { destinationKey: "slack:T123:C111:1700000000.000100", state: "pending" },
      { destinationKey: "slack:T123:C222:", state: "sent" },
    ]);
    await run.advanceTime(60);
    // The harness moves only its own Conversation's retry times.
    await getAppContext()
      .sql.db()
      .update(juniorTurnOutbox)
      .set({
        nextAttemptAt: sql`${juniorTurnOutbox.nextAttemptAt} - interval '60 seconds'`,
      })
      .where(eq(juniorTurnOutbox.conversationId, conversationId));
    await run.runUntilIdle();
    expect(run.sends().map((send) => send.destination)).toEqual([
      DIGEST_THREAD,
      DIGEST_CHANNEL,
      DIGEST_THREAD,
    ]);
    await expect(outboxStates(conversationId)).resolves.toEqual([
      { destinationKey: "slack:T123:C111:1700000000.000100", state: "sent" },
      { destinationKey: "slack:T123:C222:", state: "sent" },
    ]);
    // Compat: one message, once its last post settles.
    await expect(replyMessages(conversationId)).resolves.toHaveLength(1);
  });

  it("posts to the dispatch's Destination for a record with no outcomes", async () => {
    const run = await harness();

    await runDispatch(run, undefined);

    expect(run.sends()).toEqual([
      { text: "The digest.", destination: agentDispatchTestDestination },
    ]);
  });

  it("posts nothing for a run with no outcomes to send", async () => {
    const run = await harness();

    const conversationId = await runDispatch(run, []);

    expect(run.sends()).toEqual([]);
    await expect(outboxStates(conversationId)).resolves.toEqual([]);
  });
});
