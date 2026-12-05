// The automated-Turn limit cases of core Turns that main has no match for:
// main retries a whole run whose reply fails, and has no placement pass.
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { conversationNoteEvent } from "@/chat/conversations/structured-events";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { juniorTurnInbox } from "@/db/schema";
import { heldReply } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import {
  createEngineFixture,
  type ConversationEvent,
} from "../fixtures/engine";
import { queueSlackRateLimit } from "../msw/handlers/slack-api";

const testApp = useAppContext();

const THREAD_TS = "1712345.000600";
const NOTICE_START = "I paused automatic updates after 1 automated turns";

const noteTexts = (events: ConversationEvent[]) =>
  events
    .filter((event) => event.payload["name"] === "conversation_note")
    .map((event) =>
      String(conversationNoteEvent.parse(event.payload["content"])["text"]),
    );

/** A Conversation with a person's Turn, so no automated Turn counts yet. */
async function startConversation() {
  const fixture = await createEngineFixture({
    engine: "core",
    limits: { maxConsecutiveAutomatedTurns: 1 },
  });
  fixture.model.reply("Watching the deploy.");
  await fixture.mention({ text: "watch the deploy", ts: THREAD_TS });
  await fixture.drain();
  return fixture;
}

describe("Automated-Turn limit on core", { timeout: 60_000 }, () => {
  it("posts the notice after a reply that waited on a delivery retry", async () => {
    const fixture = await startConversation();
    fixture.model.reply("Finished.");
    // Three rate limits use up the sender's own tries, so the reply waits
    // for a later delivery.
    for (let i = 0; i < 3; i++) queueSlackRateLimit("chat.postMessage");

    await fixture.timerFires({
      conversationId: fixture.conversationId(THREAD_TS),
      intent: "Check the deploy.",
    });
    await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
    await fixture.drain();

    const posts = fixture.slackPosts(THREAD_TS);
    expect(posts.at(-1)).toMatch(new RegExp(`^${NOTICE_START}`));
    expect(posts.at(-2)).toBe("Finished.");
  });

  it("holds an Event that became due while the limit Turn ran", async () => {
    const fixture = await startConversation();
    const reply = heldReply("Still running.");
    fixture.model.reply(reply);
    await fixture.timerFires({
      conversationId: fixture.conversationId(THREAD_TS),
      intent: "Check the deploy.",
    });
    await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
    const running = fixture.drain();
    await reply.requested;

    // An Event arrives while the Turn runs, and its wait ends before the
    // Turn does, so the pass after the Turn's end could place it.
    await fixture.timerFires({
      conversationId: fixture.conversationId(THREAD_TS),
      intent: "Check it again.",
    });
    // The heartbeat writes the Event's input after it returns.
    await vi.waitFor(async () => {
      expect(
        await fixture.turnInputs(fixture.conversationId(THREAD_TS)),
      ).toHaveLength(3);
    });
    await testApp()
      .sql.db()
      .update(juniorTurnInbox)
      .set({
        createdAt: sql`${juniorTurnInbox.createdAt} - ${DEFAULT_EVENT_WAIT_MS / 1000 + 1}::integer * interval '1 second'`,
      })
      .where(
        eq(juniorTurnInbox.conversationId, fixture.conversationId(THREAD_TS)),
      );
    reply.release();
    await running;

    expect(fixture.model.agentRequests()).toBe(2);
    await expect(
      testApp()
        .sql.db()
        .select({ id: juniorTurnInbox.id })
        .from(juniorTurnInbox)
        .where(
          and(
            eq(
              juniorTurnInbox.conversationId,
              fixture.conversationId(THREAD_TS),
            ),
            isNotNull(juniorTurnInbox.droppedAt),
          ),
        ),
    ).resolves.toHaveLength(1);
    expect(
      noteTexts(await fixture.events(fixture.conversationId(THREAD_TS))),
    ).toEqual([
      expect.stringMatching(/^Automatic updates were paused.*Check it again\./),
    ]);
    expect(fixture.slackPosts(THREAD_TS).at(-1)).toMatch(
      new RegExp(`^${NOTICE_START}`),
    );
  });
});
