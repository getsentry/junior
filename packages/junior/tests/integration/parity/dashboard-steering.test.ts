// Parity cases for dashboard messages sent while a Turn runs, run on both
// Turn engines.
import { describe, expect, it } from "vitest";
import { acceptedConversationMessageSchema } from "@/api/schema";
import { cancelConversationPendingMessagesResponseSchema } from "@/api/schema/conversation-pending-messages";
import { heldReply } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const BOB = "bob@example.com";

async function post(
  fixture: Fixture,
  path: string,
  body: unknown,
  viewerEmail?: string,
) {
  const response = await fixture.webRequest(
    path,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    viewerEmail,
  );
  return acceptedConversationMessageSchema.parse(await response.json());
}

// The viewer joins the public root, as the dashboard's Join does.
async function joinAs(
  fixture: Fixture,
  conversationId: string,
  viewerEmail: string,
) {
  await fixture.webRequest(
    `/api/conversations/${encodeURIComponent(conversationId)}/subscription`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subscribed: true }),
    },
    viewerEmail,
  );
}

/** The Conversation's visible messages and Turn rows, in order. */
async function transcript(fixture: Fixture, conversationId: string) {
  return (await fixture.events(conversationId)).flatMap((event) => {
    if (event.type === "message") {
      return [
        `${String(event.payload["role"])}: ${String(event.payload["text"])}`,
      ];
    }
    if (event.type === "turn_started" || event.type === "turn_completed") {
      return [event.type];
    }
    return [];
  });
}

describe.each(ENGINES)(
  "dashboard steering on %s",
  { timeout: 60_000 },
  (engine) => {
    async function runningPublicConversation() {
      const fixture = await createEngineFixture({ engine });
      const step = heldReply({
        text: "",
        toolCalls: [{ name: "systemTime", arguments: {} }],
      });
      fixture.model.reply(step, "FIRST-DONE", "NEXT-DONE");
      const first = await post(fixture, "/api/conversations", {
        idempotencyKey: "first",
        message: "WEB-FIRST",
        visibility: "public",
      });
      await step.requested;
      return {
        fixture,
        conversationId: first.conversationId,
        messagesPath: `/api/conversations/${encodeURIComponent(first.conversationId)}/messages`,
        release: step.release,
      };
    }

    describe("turn-lifecycle:dashboard-author-steers", () => {
      it("joins the author's running Turn as its own message", async () => {
        const { fixture, conversationId, messagesPath, release } =
          await runningPublicConversation();
        await post(fixture, messagesPath, {
          idempotencyKey: "steer",
          message: "WEB-STEER",
        });
        release();
        await fixture.drain();

        expect(fixture.model.agentPrompts()).toHaveLength(2);
        expect(await transcript(fixture, conversationId)).toEqual([
          "user: WEB-FIRST",
          "turn_started",
          "user: WEB-STEER",
          "assistant: FIRST-DONE",
          "turn_completed",
        ]);
      });
    });

    describe("turn-lifecycle:cancel-queued", () => {
      it("drops a message that waits for its own Turn, and runs no Turn for it", async () => {
        const { fixture, conversationId, messagesPath, release } =
          await runningPublicConversation();
        await joinAs(fixture, conversationId, BOB);
        const bob = await post(
          fixture,
          messagesPath,
          { idempotencyKey: "bob", message: "WEB-BOB" },
          BOB,
        );
        const cancelled = cancelConversationPendingMessagesResponseSchema.parse(
          await (
            await fixture.webRequest(
              `/api/conversations/${encodeURIComponent(conversationId)}/pending-messages`,
              {
                method: "DELETE",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ inboundMessageIds: [bob.messageId] }),
              },
              BOB,
            )
          ).json(),
        );
        release();
        await fixture.drain();

        expect(cancelled.cancelledInboundMessageIds).toEqual([bob.messageId]);
        expect(fixture.model.agentPrompts()).toHaveLength(2);
        expect(await transcript(fixture, conversationId)).toEqual([
          "user: WEB-FIRST",
          "turn_started",
          "assistant: FIRST-DONE",
          "turn_completed",
        ]);
      });
    });

    describe("turn-lifecycle:dashboard-other-participant-waits", () => {
      it("runs another participant's message in its own Turn after", async () => {
        const { fixture, conversationId, messagesPath, release } =
          await runningPublicConversation();
        await joinAs(fixture, conversationId, BOB);
        await post(
          fixture,
          messagesPath,
          { idempotencyKey: "bob", message: "WEB-BOB" },
          BOB,
        );
        release();
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(3);
        // The first Turn never reads Bob's message, and his Turn sees its
        // answer.
        expect(JSON.stringify(prompts.slice(0, 2))).not.toContain("WEB-BOB");
        expect(JSON.stringify(prompts[2])).toContain("FIRST-DONE");
        const events = await transcript(fixture, conversationId);
        // Core delivers a Turn's reply after the commit that ends it, so
        // Bob's message can come before that reply in the transcript.
        expect(events.filter((event) => event !== "user: WEB-BOB")).toEqual([
          "user: WEB-FIRST",
          "turn_started",
          "assistant: FIRST-DONE",
          "turn_completed",
          "turn_started",
          "assistant: NEXT-DONE",
          "turn_completed",
        ]);
        expect(events.indexOf("user: WEB-BOB")).toBeGreaterThan(
          events.indexOf("turn_started"),
        );
      });
    });

    describe("turn-lifecycle:dashboard-batch-same-owner", () => {
      it("answers one participant's waiting messages in one Turn", async () => {
        const { fixture, conversationId, messagesPath, release } =
          await runningPublicConversation();
        await joinAs(fixture, conversationId, BOB);
        for (const [key, message] of [
          ["bob-1", "WEB-BOB-1"],
          ["bob-2", "WEB-BOB-2"],
        ]) {
          await post(
            fixture,
            messagesPath,
            { idempotencyKey: key, message },
            BOB,
          );
        }
        release();
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(3);
        expect(JSON.stringify(prompts[2])).toContain("WEB-BOB-1");
        expect(JSON.stringify(prompts[2])).toContain("WEB-BOB-2");
        const events = await transcript(fixture, conversationId);
        expect(events.filter((event) => event === "turn_started")).toHaveLength(
          2,
        );
        expect(
          events.filter((event) => event.startsWith("assistant:")),
        ).toEqual(["assistant: FIRST-DONE", "assistant: NEXT-DONE"]);
      });
    });
  },
);
