// A bot's Slack input through core's Slack ingress and a whole core Turn.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreadImpl } from "chat";
import { http, HttpResponse } from "msw";
import { createSlackActor } from "@/chat/actor";
import { readRootConversation } from "@/chat/child-agents/root-conversation";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { buildSlackInboundMessage } from "@/chat/task-execution/slack-work";
import type { InboundMessage } from "@/chat/task-execution/state";
import { appendCoreInboundMessage } from "@/turn-steps/ingress";
import { setModelReplies } from "../fixtures/ai-emulator";
import { createSlackAdapterFixture } from "../fixtures/conversation-work";
import { createAssistantMessage } from "../fixtures/model-stream";
import { createTestMessage } from "../fixtures/slack-harness";
import { createTurnHarness, type TurnHarness } from "../fixtures/turn-harness";
import { useAppContext } from "../fixtures/app-context";
import { conversationsRepliesPage } from "../fixtures/slack/factories/api";
import { mswServer } from "../msw/server";

const testApp = useAppContext();

let harness: TurnHarness;

describe("advanceTurn with a Slack bot's input", () => {
  beforeEach(async () => {
    harness = await createTurnHarness(testApp());
  });

  afterEach(async () => {
    await harness.close();
  });

  it("writes a bot's message with no author Identity, so Guardian reads it as another person's", async () => {
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Done." }),
    ]);
    const { teamId, channelId, threadTs } = harness.location;
    // The thread holds only the bot's message.
    mswServer.use(
      http.post("https://slack.com/api/conversations.replies", () =>
        HttpResponse.json(conversationsRepliesPage({ messages: [] })),
      ),
    );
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
      stateAdapter: testApp().state,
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
          testApp(),
          testApp().sql,
          bot,
        ),
      },
    };

    await appendCoreInboundMessage(harness.withAppQueue(testApp()), inbound, {
      conversationStore: testApp().stores.conversations,
      state: testApp().state,
    });
    await harness.runUntilIdle();

    const events = await harness.events();
    const stored = events.find((event) => event.data.type === "message");
    expect(stored?.data).toMatchObject({ role: "user", text: message.text });
    expect(stored?.data).not.toHaveProperty("authorIdentityId");
    // The bot is the Turn's Actor, but its own request never authorizes.
    await expect(
      readRootConversation(testApp(), {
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
