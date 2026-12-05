// A deploy that flips `JUNIOR_TURN_ENGINE` leaves the old engine's work in
// flight, as queue sends stay on the deployment that sent them. What the new
// engine's deployment then does to the Conversation reaches both engines.
import { describe, expect, it } from "vitest";
import { eq, max } from "drizzle-orm";
import { acceptedConversationMessageSchema } from "@/api/schema";
import {
  cancelConversationPendingMessagesResponseSchema,
  conversationPendingMessagesReportSchema,
} from "@/api/schema/conversation-pending-messages";
import { juniorConversationReadPositions } from "@/db/schema/conversation-read-positions";
import { juniorConversationEvents } from "@/db/schema/conversation-events";
import { useAppContext } from "../../fixtures/app-context";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { sessionTaskPlugin } from "../../fixtures/session-task-plugin";

const testApp = useAppContext();
const THREAD_TS = "1712345.009300";
const STOP_TS = "1712345.009400";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

async function webPost(fixture: Fixture, path: string, body: unknown) {
  const response = await fixture.webRequest(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return acceptedConversationMessageSchema.parse(await response.json());
}

async function pendingReport(fixture: Fixture, path: string) {
  const response = await fixture.webRequest(`${path}/pending-messages`, {
    method: "GET",
  });
  return conversationPendingMessagesReportSchema.parse(await response.json());
}

describe.each(ENGINES)(
  "a Conversation across a flip from %s",
  { timeout: 60_000 },
  (engine) => {
    describe("intake:slack-redelivery-dedupe-across-flip", () => {
      it("takes a Slack retry that reaches the new engine as the input the old engine saved", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        const first = heldReply("OLD-DONE");
        fixture.model.reply(first, "AGAIN");
        const mention = await fixture.mention({
          text: "OLD-ASK",
          ts: THREAD_TS,
        });
        await first.requested;

        fixture.flipEngine();
        const receipts = () =>
          fixture.slackReactions(THREAD_TS).filter((name) => name === "eyes");
        const before = receipts().length;
        await fixture.settleNewWork(() =>
          fixture.retry(mention.event, mention.eventId),
        );
        first.release();
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(1);
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["OLD-DONE"]);
        // The new engine knows the message is saved, so it adds no receipt.
        expect(receipts()).toHaveLength(before);
      });
    });

    describe("intake:web-retry-across-flip", () => {
      it("marks a web message read when its retry after a flip loses its wake", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        fixture.model.reply("FIRST-DONE", "AGAIN-DONE");
        const first = await webPost(fixture, "/api/conversations", {
          idempotencyKey: "first",
          message: "WEB-FIRST",
          visibility: "private",
        });
        await fixture.drain();
        const path = `/api/conversations/${encodeURIComponent(first.conversationId)}`;
        const again = { idempotencyKey: "again", message: "WEB-AGAIN" };
        await webPost(fixture, `${path}/messages`, again);
        // The reply comes after the read position that the send moved.
        await fixture.drain();

        fixture.flipEngine();
        fixture.failNextWake();
        await fixture
          .webRequest(`${path}/messages`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(again),
          })
          .catch(() => undefined);
        await fixture.drain();

        const db = testApp().sql.db();
        const [read] = await db
          .select({ lastReadSeq: juniorConversationReadPositions.lastReadSeq })
          .from(juniorConversationReadPositions)
          .where(
            eq(
              juniorConversationReadPositions.conversationId,
              first.conversationId,
            ),
          );
        const [last] = await db
          .select({ seq: max(juniorConversationEvents.seq) })
          .from(juniorConversationEvents)
          .where(
            eq(juniorConversationEvents.conversationId, first.conversationId),
          );
        expect(read?.lastReadSeq).toBe(last?.seq);
        expect(fixture.model.agentRequests()).toBe(2);
      });
    });

    describe("turn-lifecycle:stop-across-flip", () => {
      it("ends the old engine's Turn on a stop that reaches the new engine", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        const first = heldReply("OLD-DONE");
        fixture.model.reply(first);
        await fixture.mention({ text: "OLD-ASK", ts: THREAD_TS });
        await first.requested;

        fixture.flipEngine();
        await fixture.stopButton({ eventTs: STOP_TS, threadTs: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).not.toContain("OLD-DONE");
        const outcomes = (
          await fixture.events(fixture.conversationId(THREAD_TS))
        )
          .filter((event) => event.type === "turn_completed")
          .map((event) => event.payload["outcome"]);
        expect(outcomes).toEqual(["cancelled"]);
      });
    });

    describe("turn-lifecycle:queued-across-flip", () => {
      it("lists and cancels the messages that wait on both sides of a flip", async () => {
        const fixture = await createEngineFixture({ engine, flippable: true });
        const step = heldReply({
          text: "",
          toolCalls: [{ name: "systemTime", arguments: {} }],
        });
        fixture.model.reply(step, "FIRST-DONE");
        const first = await webPost(fixture, "/api/conversations", {
          idempotencyKey: "first",
          message: "WEB-FIRST",
          visibility: "private",
        });
        await step.requested;
        const path = `/api/conversations/${encodeURIComponent(first.conversationId)}`;
        const old = await webPost(fixture, `${path}/messages`, {
          idempotencyKey: "old",
          message: "WEB-OLD",
        });

        fixture.flipEngine();
        const later = await webPost(fixture, `${path}/messages`, {
          idempotencyKey: "new",
          message: "WEB-NEW",
        });
        const pending = await pendingReport(fixture, path);
        const cancelled = cancelConversationPendingMessagesResponseSchema.parse(
          await (
            await fixture.webRequest(`${path}/pending-messages`, {
              method: "DELETE",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ receivedBefore: pending.generatedAt }),
            })
          ).json(),
        );
        step.release();
        await fixture.drain();

        expect(
          pending.messages.map((message) => message.messageId).sort(),
        ).toEqual([old.messageId, later.messageId].sort());
        expect([...cancelled.cancelledInboundMessageIds].sort()).toEqual(
          [old.messageId, later.messageId].sort(),
        );
        const read = fixture.model
          .agentPrompts()
          .flatMap((prompt) => messageTexts(prompt))
          .join("\n");
        expect(read).not.toContain("WEB-OLD");
        expect(read).not.toContain("WEB-NEW");
      });
    });

    describe("delivery:turn-end-task-across-flip", () => {
      it("runs the session tasks of a Turn that ends after a flip", async () => {
        const { plugin, runs } = sessionTaskPlugin();
        const fixture = await createEngineFixture({
          engine,
          flippable: true,
          plugins: [plugin],
        });
        const first = heldReply("The deploy finished.");
        fixture.model.reply(first);
        await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
        await first.requested;

        fixture.flipEngine();
        first.release();
        await fixture.drain();

        expect(runs).toHaveLength(1);
        expect(runs[0]).toMatchObject({
          conversationId: fixture.conversationId(THREAD_TS),
          transcript: [
            { role: "user", text: "is the deploy done?" },
            { role: "assistant", text: "The deploy finished." },
          ],
        });
      });
    });
  },
);
