// A bot's Slack input through core's Slack ingress and a whole core Turn.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreadImpl as SlackThreadImpl } from "chat";
import { http, HttpResponse } from "msw";
import { createSlackActor } from "@/chat/actor";
import { readRootConversation } from "@/chat/child-agents/root-conversation";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { buildSlackInboundMessage } from "@/chat/task-execution/slack-work";
import type { InboundMessage } from "@/chat/task-execution/state";
import { eq } from "drizzle-orm";
import { juniorTurnInbox } from "@/db/schema";
import {
  appendCoreInboundMessage,
  appendCoreInboundMessages,
} from "@/turn-steps/ingress";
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

// A bot's Slack mention at `ts` in the harness thread, as intake builds it.
// Intake binds no author Identity unless it sets one.
function botMention(ts: string, text: string): InboundMessage {
  const { teamId, channelId, threadTs } = harness.location;
  const message = createTestMessage({
    id: ts,
    text,
    slackThreadId: `slack:${channelId}:${threadTs}`,
    author: { userId: "UBOT", isBot: true },
    isMention: true,
    raw: { channel: channelId, ts, thread_ts: threadTs, bot_id: "BBOT" },
  });
  const slackThread = new SlackThreadImpl({
    adapter: createSlackAdapterFixture(),
    stateAdapter: testApp().state,
    id: `slack:${channelId}:${threadTs}`,
    channelId,
    currentMessage: message,
    initialMessage: message,
    isDM: false,
  });
  return buildSlackInboundMessage(testApp(), {
    conversationId: harness.conversationId,
    installation: { teamId },
    message,
    receivedAtMs: Date.now(),
    route: "mention",
    slackThread,
  });
}

describe("advanceTurn with a Slack bot's input", () => {
  beforeEach(async () => {
    harness = await createTurnHarness(testApp());
  });

  afterEach(async () => {
    await harness.close();
  });

  it("writes a bot's message with no author Identity, so Guardian reads it as an agent's", async () => {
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
      slackThreadId: `slack:${channelId}:${threadTs}`,
      author: { userId: "UBOT", isBot: true },
      isMention: true,
      raw: { channel: channelId, ts: threadTs, bot_id: "BBOT" },
    });
    const slackThread = new SlackThreadImpl({
      adapter: createSlackAdapterFixture(),
      stateAdapter: testApp().state,
      id: `slack:${channelId}:${threadTs}`,
      channelId,
      currentMessage: message,
      initialMessage: message,
      isDM: false,
    });
    const built = buildSlackInboundMessage(testApp(), {
      conversationId: harness.conversationId,
      installation: { teamId },
      message,
      receivedAtMs: Date.now(),
      route: "mention",
      slackThread,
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
        { author: "agent", text: message.text },
        { author: "assistant", text: "Done." },
      ],
    });
  });
  // turn-lifecycle:unknown-author-own-turn. Main's mailbox gives input with
  // no known author its own attempt (attempt-selection.ts:hasSameOwner).
  it("gives each bot message with no author Identity its own Turn", async () => {
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "First." }),
      createAssistantMessage({ type: "text", text: "Second." }),
    ]);
    mswServer.use(
      http.post("https://slack.com/api/conversations.replies", () =>
        HttpResponse.json(conversationsRepliesPage({ messages: [] })),
      ),
    );
    const { threadTs } = harness.location;
    if (!threadTs) throw new Error("The harness thread has no ts");
    const later = `${Number(threadTs) + 1}.000100`;

    await appendCoreInboundMessages(
      harness.withAppQueue(testApp()),
      [botMention(threadTs, "Run the check."), botMention(later, "And this.")],
      { conversationStore: testApp().stores.conversations },
    );
    await harness.runUntilIdle();

    const inputs = await testApp()
      .sql.db()
      .select({
        actorIdentityId: juniorTurnInbox.actorIdentityId,
        turnId: juniorTurnInbox.turnId,
      })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.conversationId, harness.conversationId));
    expect(inputs.map((input) => input.actorIdentityId)).toEqual([null, null]);
    expect(new Set(inputs.map((input) => input.turnId)).size).toBe(2);
    const replies = (await harness.history()).filter(
      (message) => message.role === "assistant",
    );
    expect(replies).toHaveLength(2);
  });
});
