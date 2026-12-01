// The timing facts that core's Slack ingress stores on an input, which the
// host's `chat.turn` span reads for its delivery lag.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreadImpl } from "chat";
import { eq } from "drizzle-orm";
import { createSlackActor } from "@/chat/actor";
import { getConversationStore, getSqlExecutor } from "@/chat/db";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { getStateAdapter } from "@/chat/state/adapter";
import { buildSlackInboundMessage } from "@/chat/task-execution/slack-work";
import type { InboundMessage } from "@/chat/task-execution/state";
import { juniorTurnInbox } from "@/db/schema";
import { turnInputPayloadSchema } from "@/turn-steps/input-payload";
import { appendCoreInboundMessage } from "@/turn-steps/ingress";
import { createSlackAdapterFixture } from "../fixtures/conversation-work";
import { createTestMessage } from "../fixtures/slack-harness";
import { createTurnHarness, type TurnHarness } from "../fixtures/turn-harness";

let harness: TurnHarness;

describe("core ingress timing", () => {
  beforeEach(async () => {
    harness = await createTurnHarness();
  });

  afterEach(async () => {
    await harness.close();
  });

  it("stores when ingress received a Slack message and when Slack sent it", async () => {
    const { teamId, channelId, threadTs } = harness.location;
    const threadId = `slack:${channelId}:${threadTs}`;
    const message = createTestMessage({
      text: "Check the deploy.",
      threadId,
      author: { userId: "U123" },
      isMention: true,
      raw: { channel: channelId, ts: threadTs },
    });
    const thread = new ThreadImpl({
      adapter: createSlackAdapterFixture(),
      stateAdapter: getStateAdapter(),
      id: threadId,
      channelId,
      currentMessage: message,
      initialMessage: message,
      isDM: false,
    });
    const sentAtMs = Date.parse("2026-12-01T10:00:00.000Z");
    const receivedAtMs = sentAtMs + 1_500;
    const built = buildSlackInboundMessage({
      conversationId: harness.conversationId,
      installation: { teamId },
      message,
      receivedAtMs,
      route: "mention",
      thread,
    });
    const inbound: InboundMessage = {
      ...built,
      createdAtMs: sentAtMs,
      input: {
        ...built.input,
        authorIdentityId: await resolveActorIdentityId(
          getSqlExecutor(),
          createSlackActor(teamId, "U123", null),
        ),
      },
    };

    await harness.withAppQueue(() =>
      appendCoreInboundMessage(inbound, {
        conversationStore: getConversationStore(),
        state: getStateAdapter(),
      }),
    );

    const [row] = await getSqlExecutor()
      .db()
      .select({
        payload: juniorTurnInbox.payload,
        sentAt: juniorTurnInbox.sentAt,
      })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.idempotencyKey, inbound.inboundMessageId));
    expect(row?.sentAt.getTime()).toBe(sentAtMs);
    expect(turnInputPayloadSchema.parse(row?.payload).receivedAtMs).toBe(
      receivedAtMs,
    );
  });
});
