import { getAppContext } from "@/app/context";
// A bot's Slack input through core's Slack ingress and a whole core Turn.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreadImpl } from "chat";
import { createSlackActor } from "@/chat/actor";
import { readRootConversation } from "@/chat/child-agents/root-conversation";
import { getConversationStore } from "@/chat/db";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { getStateAdapter } from "@/chat/state/adapter";
import { buildSlackInboundMessage } from "@/chat/task-execution/slack-work";
import type { InboundMessage } from "@/chat/task-execution/state";
import { appendCoreInboundMessage } from "@/turn-steps/ingress";
import { setModelReplies } from "../fixtures/ai-emulator";
import { createSlackAdapterFixture } from "../fixtures/conversation-work";
import { createAssistantMessage } from "../fixtures/model-stream";
import { createTestMessage } from "../fixtures/slack-harness";
import { createTurnHarness, type TurnHarness } from "../fixtures/turn-harness";

let harness: TurnHarness;

describe("advanceTurn with a Slack bot's input", () => {
  beforeEach(async () => {
    harness = await createTurnHarness();
  });

  afterEach(async () => {
    await harness.close();
  });

  it("writes a bot's message with no author Identity, so Guardian reads it as another person's", async () => {
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Done." }),
    ]);
    const { teamId, channelId, threadTs } = harness.location;
    const bot = createSlackActor(teamId, "UBOT", null);
    const message = createTestMessage({
      text: "Run the check.",
      threadId: `slack:${channelId}:${threadTs}`,
      author: { userId: "UBOT", isBot: true },
      isMention: true,
      raw: { channel: channelId, ts: threadTs, bot_id: "BBOT" },
    });
    const thread = new ThreadImpl({
      adapter: createSlackAdapterFixture(),
      stateAdapter: getStateAdapter(),
      id: `slack:${channelId}:${threadTs}`,
      channelId,
      currentMessage: message,
      initialMessage: message,
      isDM: false,
    });
    const built = buildSlackInboundMessage({
      conversationId: harness.conversationId,
      installation: { teamId },
      message,
      receivedAtMs: Date.now(),
      route: "mention",
      thread,
    });
    const inbound: InboundMessage = {
      ...built,
      input: {
        ...built.input,
        // Slack intake binds an allowed bot's own Identity.
        authorIdentityId: await resolveActorIdentityId(
          getAppContext().sql,
          bot,
        ),
      },
    };

    await harness.withAppQueue(() =>
      appendCoreInboundMessage(getAppContext(), inbound, {
        conversationStore: getConversationStore(),
        state: getStateAdapter(),
      }),
    );
    await harness.runUntilIdle();

    const events = await harness.events();
    const stored = events.find((event) => event.data.type === "message");
    expect(stored?.data).toMatchObject({ role: "user", text: message.text });
    expect(stored?.data).not.toHaveProperty("authorIdentityId");
    // The bot is the Turn's Actor, but its own request never authorizes.
    await expect(
      readRootConversation(getAppContext(), {
        actor: bot,
        conversationId: harness.conversationId,
      }),
    ).resolves.toMatchObject({
      messages: [
        { author: "other person", text: message.text },
        { author: "assistant", text: "Done." },
      ],
    });
  });
});
