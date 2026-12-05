// Parity cases for the signals that show a Turn is active: `turnActive` and
// the `working` status that the dashboard's thinking indicator, its Stop
// button and MCP polling read, run on both Turn engines.
import { describe, expect, it } from "vitest";
import { acceptedConversationMessageSchema } from "@/api/schema";
import { heldReply } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

type Summary = { conversationId: string; status: string; turnActive: boolean };

async function getJson(fixture: Fixture, path: string): Promise<unknown> {
  return await (await fixture.webRequest(path, { method: "GET" })).json();
}

/** What the detail and the feed row show of the Conversation. */
async function shown(fixture: Fixture, conversationId: string) {
  const path = `/api/conversations/${encodeURIComponent(conversationId)}`;
  const detail = (await getJson(fixture, path)) as Summary;
  const feed = (await getJson(fixture, "/api/conversations")) as {
    conversations: Summary[];
  };
  const row = feed.conversations.find(
    (item) => item.conversationId === conversationId,
  );
  return {
    detail: { status: detail.status, turnActive: detail.turnActive },
    feed: row && { status: row.status, turnActive: row.turnActive },
  };
}

/** A new private Conversation whose first Turn waits in its first step. */
async function runningConversation(engine: Engine) {
  const fixture = await createEngineFixture({ engine });
  const step = heldReply({
    text: "",
    toolCalls: [{ name: "systemTime", arguments: {} }],
  });
  fixture.model.reply(step, "FIRST-DONE");
  const response = await fixture.webRequest("/api/conversations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      idempotencyKey: "first",
      message: "WEB-FIRST",
      visibility: "private",
    }),
  });
  const { conversationId } = acceptedConversationMessageSchema.parse(
    await response.json(),
  );
  await step.requested;
  return { conversationId, fixture, release: step.release };
}

describe.each(ENGINES)("turn activity on %s", (engine) => {
  describe("turn-lifecycle:status-working", () => {
    it("shows a running Turn as active in the detail and the feed, and not once it ends", async () => {
      const { conversationId, fixture, release } =
        await runningConversation(engine);

      const active = { status: "working", turnActive: true };
      expect(await shown(fixture, conversationId)).toEqual({
        detail: active,
        feed: active,
      });

      release();
      await fixture.drain();
      const ended = { status: "done", turnActive: false };
      expect(await shown(fixture, conversationId)).toEqual({
        detail: ended,
        feed: ended,
      });
    });
  });

  describe("turn-lifecycle:thinking-indicator", () => {
    it("stops showing the Turn as active once the person stops it", async () => {
      const { conversationId, fixture, release } =
        await runningConversation(engine);
      expect((await shown(fixture, conversationId)).detail.turnActive).toBe(
        true,
      );

      await fixture.webRequest(
        `/api/conversations/${encodeURIComponent(conversationId)}/stop`,
        { method: "POST" },
      );
      release();
      await fixture.drain();
      const stopped = { status: "stopped", turnActive: false };
      expect(await shown(fixture, conversationId)).toEqual({
        detail: stopped,
        feed: stopped,
      });
    });
  });
});
