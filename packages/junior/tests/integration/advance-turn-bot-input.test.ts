import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreadImpl as SlackThreadImpl } from "chat";
import { http, HttpResponse } from "msw";
import { createSlackActor } from "@/chat/actor";
import { readRootThread } from "@/chat/child-agents/root-thread";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { buildSlackInboundMessage } from "@/chat/ingress/slack-inbound-message";
import type { InboundMessage } from "@/turn-steps/inbound-message";
import { and, eq, sql } from "drizzle-orm";
import { juniorThreadEvents, juniorTurnInbox } from "@/db/schema";
import {
  appendCoreInboundMessage,
  appendCoreInboundMessages,
} from "@/turn-steps/ingress";
import { setModelReplies } from "../fixtures/ai-emulator";
import { createSlackAdapterFixture } from "../fixtures/thread-work";
import { createAssistantMessage } from "../fixtures/model-stream";
import { createTestMessage } from "../fixtures/slack-harness";
import { createTurnHarness, type TurnHarness } from "../fixtures/turn-harness";
import { useAppContext } from "../fixtures/app-context";
import { threadsRepliesPage } from "../fixtures/slack/factories/api";
import { mswServer } from "../msw/server";

const testApp = useAppContext();

let harness: TurnHarness;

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
    threadId: harness.threadId,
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
    mswServer.use(
      http.post("https://slack.com/api/conversations.replies", () =>
        HttpResponse.json(threadsRepliesPage({ messages: [] })),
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
      threadId: harness.threadId,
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
        authorIdentityId: await resolveActorIdentityId(
          testApp(),
          testApp().sql,
          bot,
        ),
      },
    };

    await appendCoreInboundMessage(harness.withAppQueue(testApp()), inbound, {
      threadStore: testApp().stores.threads,
    });
    await harness.runUntilIdle();

    const events = await harness.events();
    const stored = events.find((event) => event.data.type === "message");
    expect(stored?.data).toMatchObject({ role: "user", text: message.text });
    expect(stored?.data).not.toHaveProperty("authorIdentityId");
    await expect(
      readRootThread(testApp(), {
        actor: bot,
        threadId: harness.threadId,
      }),
    ).resolves.toMatchObject({
      messages: [
        { author: "agent", text: message.text },
        { author: "assistant", text: "Done." },
      ],
    });

    await testApp()
      .sql.db()
      .update(juniorThreadEvents)
      .set({
        payload: sql`jsonb_set(${juniorThreadEvents.payload}, '{meta,author,fullName}', 'null')`,
      })
      .where(
        and(
          eq(juniorThreadEvents.threadId, harness.threadId),
          eq(juniorThreadEvents.seq, stored!.seq),
        ),
      );
    await expect(
      readRootThread(testApp(), {
        actor: bot,
        threadId: harness.threadId,
      }),
    ).resolves.toMatchObject({
      messages: [{ author: "agent", text: message.text }, {}],
    });
  });
  it("gives each bot message with no author Identity its own Turn", async () => {
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "First." }),
      createAssistantMessage({ type: "text", text: "Second." }),
    ]);
    mswServer.use(
      http.post("https://slack.com/api/conversations.replies", () =>
        HttpResponse.json(threadsRepliesPage({ messages: [] })),
      ),
    );
    const { threadTs } = harness.location;
    if (!threadTs) throw new Error("The harness thread has no ts");
    const later = `${Number(threadTs) + 1}.000100`;

    await appendCoreInboundMessages(
      harness.withAppQueue(testApp()),
      [botMention(threadTs, "Run the check."), botMention(later, "And this.")],
      { threadStore: testApp().stores.threads },
    );
    await harness.runUntilIdle();

    const inputs = await testApp()
      .sql.db()
      .select({
        actorIdentityId: juniorTurnInbox.actorIdentityId,
        turnId: juniorTurnInbox.turnId,
      })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.threadId, harness.threadId));
    expect(inputs.map((input) => input.actorIdentityId)).toEqual([null, null]);
    expect(new Set(inputs.map((input) => input.turnId)).size).toBe(2);
    const replies = (await harness.history()).filter(
      (message) => message.role === "assistant",
    );
    expect(replies).toHaveLength(2);
  });
});
