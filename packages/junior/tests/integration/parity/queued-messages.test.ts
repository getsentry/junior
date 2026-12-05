// Parity cases for the dashboard actions on queued person messages, run
// on both Turn engines.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { acceptedConversationMessageSchema } from "@/api/schema";
import { stopConversationTurnResponseSchema } from "@/api/schema/conversation-stop";
import {
  cancelConversationPendingMessagesResponseSchema,
  conversationDetailWithMailboxReportSchema,
  conversationPendingMessagesReportSchema,
} from "@/api/schema/conversation-pending-messages";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const SLACK_THREAD_TS = "1712345.000300";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

async function post(fixture: Fixture, path: string, body: unknown) {
  const response = await fixture.webRequest(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return acceptedConversationMessageSchema.parse(await response.json());
}

const conversationPath = (id: string) =>
  `/api/conversations/${encodeURIComponent(id)}`;

/** A new private Conversation whose first Turn waits after one step. */
async function runningConversation(engine: Engine) {
  const fixture = await createEngineFixture({ engine });
  const step = heldReply({
    text: "",
    toolCalls: [{ name: "systemTime", arguments: {} }],
  });
  fixture.model.reply(step, "FIRST-DONE");
  const first = await post(fixture, "/api/conversations", {
    idempotencyKey: "first",
    message: "WEB-FIRST",
    visibility: "private",
  });
  await step.requested;
  return {
    fixture,
    path: conversationPath(first.conversationId),
    conversationId: first.conversationId,
    release: step.release,
  };
}

async function pendingReport(
  fixture: Fixture,
  path: string,
  viewerEmail?: string,
) {
  const response = await fixture.webRequest(
    `${path}/pending-messages`,
    { method: "GET" },
    viewerEmail,
  );
  return conversationPendingMessagesReportSchema.parse(await response.json());
}

async function conversationDetail(fixture: Fixture, path: string) {
  const response = await fixture.webRequest(path, { method: "GET" });
  return z.object({ status: z.string() }).parse(await response.json());
}

const cancelInit = (body: unknown): RequestInit => ({
  method: "DELETE",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe.each(ENGINES)(
  "queued messages on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("turn-lifecycle:pending-messages-list", () => {
      it("lists unread messages, redacted for a non-participant", async () => {
        const { fixture, path, release } = await runningConversation(engine);
        const queued = await post(fixture, `${path}/messages`, {
          idempotencyKey: "queued",
          message: "WEB-QUEUED",
        });
        const own = await pendingReport(fixture, path);
        const stranger = await pendingReport(
          fixture,
          path,
          "mallory@example.com",
        );
        const detail = conversationDetailWithMailboxReportSchema.parse(
          await (
            await fixture.webRequest(`${path}?mailbox=true`, { method: "GET" })
          ).json(),
        );
        release();
        await fixture.drain();
        const after = await pendingReport(fixture, path);

        const shared = {
          createdAt: expect.any(String),
          delivery: "interrupt",
          inboundMessageId: queued.messageId,
          messageId: queued.messageId,
          receivedAt: expect.any(String),
          role: "user",
          source: "web",
        };
        expect(own.messages).toEqual([
          {
            ...shared,
            actorIdentity: { email: "alice@example.com" },
            actorIdentityId: expect.any(String),
            text: "WEB-QUEUED",
          },
        ]);
        expect(stranger.messages).toEqual([{ ...shared, redacted: true }]);
        expect(detail.mailbox.messages).toEqual(own.messages);
        expect(after.messages).toEqual([]);
      });

      it("lists a Slack thread message that waits", async () => {
        const fixture = await createEngineFixture({ engine });
        const step = heldReply({
          text: "",
          toolCalls: [{ name: "systemTime", arguments: {} }],
        });
        fixture.model.reply(step, "FIRST-DONE", "NEXT-DONE");
        await fixture.mention({ text: "SLACK-FIRST", ts: SLACK_THREAD_TS });
        await step.requested;
        await fixture.mention({
          text: "SLACK-QUEUED",
          ts: "1712345.000400",
          threadTs: SLACK_THREAD_TS,
        });
        const report = await pendingReport(
          fixture,
          conversationPath(fixture.conversationId(SLACK_THREAD_TS)),
        );
        step.release();
        await fixture.drain();

        // Main shows the raw Slack text, with the bot's mention. Core saves
        // the text without it, as both transcripts show it.
        const botMention = expect.objectContaining({ slackUserId: "U0BOT" });
        const slackText =
          engine === "main"
            ? {
                text: "<@U0BOT> SLACK-QUEUED",
                mentions: [botMention],
              }
            : { text: "SLACK-QUEUED" };
        expect(report.messages).toEqual([
          {
            actorIdentity: {
              email: "testuser@example.com",
              fullName: "Test User",
              slackUserId: "U0TEST",
              slackUserName: "testuser",
            },
            actorIdentityId: expect.any(String),
            createdAt: expect.any(String),
            delivery: "interrupt",
            inboundMessageId: expect.any(String),
            // The id of the message in this engine's transcript.
            messageId: (
              await fixture.events(fixture.conversationId(SLACK_THREAD_TS))
            )
              .filter(
                (event) =>
                  event.type === "message" &&
                  event.payload["text"] === "SLACK-QUEUED",
              )
              .map((event) => event.payload["messageId"])
              .at(0),
            receivedAt: expect.any(String),
            role: "user",
            source: "slack",
            ...slackText,
          },
        ]);
      });
    });

    describe("turn-lifecycle:cancel-queued", () => {
      it("drops the messages queued up to the snapshot and runs on", async () => {
        const { fixture, path, conversationId, release } =
          await runningConversation(engine);
        const dropped = await post(fixture, `${path}/messages`, {
          idempotencyKey: "dropped",
          message: "WEB-DROPPED",
        });
        const { generatedAt } = await pendingReport(fixture, path);
        const kept = await post(fixture, `${path}/messages`, {
          idempotencyKey: "kept",
          message: "WEB-KEPT",
        });

        // A non-participant learns nothing.
        await expect(
          fixture.dashboardRequest(
            "mallory@example.com",
            `${path}/pending-messages`,
            cancelInit({ receivedBefore: generatedAt }),
          ),
        ).rejects.toThrow(/returned 404/);
        const cancelled = cancelConversationPendingMessagesResponseSchema.parse(
          await (
            await fixture.webRequest(
              `${path}/pending-messages`,
              cancelInit({ receivedBefore: generatedAt }),
            )
          ).json(),
        );
        const pending = await pendingReport(fixture, path);
        release();
        await fixture.drain();

        expect(cancelled).toEqual({
          cancelledCount: 1,
          cancelledInboundMessageIds: [dropped.messageId],
          conversationId,
        });
        expect(pending.messages.map((message) => message.messageId)).toEqual([
          kept.messageId,
        ]);
        // The running Turn goes on and reads only the kept message.
        const read = fixture.model
          .agentPrompts()
          .flatMap((prompt) => messageTexts(prompt))
          .join("\n");
        expect(read).toContain("WEB-KEPT");
        expect(read).not.toContain("WEB-DROPPED");
        expect(fixture.model.agentPrompts()).toHaveLength(2);
      });
    });

    describe("delivery:reader-status-failed-turn-needs-input", () => {
      it("reads idle after a cancel drops the only queued message", async () => {
        const fixture = await createEngineFixture({ engine });
        let path = "";
        let statusBefore = "";
        await fixture.together(async () => {
          const first = await post(fixture, "/api/conversations", {
            idempotencyKey: "only",
            message: "WEB-ONLY",
            visibility: "private",
          });
          path = conversationPath(first.conversationId);
          statusBefore = (await conversationDetail(fixture, path)).status;
          await fixture.webRequest(
            `${path}/pending-messages`,
            cancelInit({ inboundMessageIds: [first.messageId] }),
          );
        });
        await fixture.drain();

        expect(statusBefore).toBe("working");
        expect((await conversationDetail(fixture, path)).status).toBe("idle");
        expect(fixture.model.agentPrompts()).toHaveLength(0);
      });
    });

    describe("turn-lifecycle:edit-queued", () => {
      it("takes an edited message out of the queue unread", async () => {
        const { fixture, path, release } = await runningConversation(engine);
        const edited = await post(fixture, `${path}/messages`, {
          idempotencyKey: "edited",
          message: "WEB-ORIGINAL",
        });
        // The composer gets the text back from the pending message.
        const before = await pendingReport(fixture, path);
        const cancelled = cancelConversationPendingMessagesResponseSchema.parse(
          await (
            await fixture.webRequest(
              `${path}/pending-messages`,
              cancelInit({ inboundMessageIds: [edited.messageId] }),
            )
          ).json(),
        );
        release();
        await fixture.drain();

        expect(
          before.messages.map((message) =>
            "text" in message ? message.text : undefined,
          ),
        ).toEqual(["WEB-ORIGINAL"]);
        expect(cancelled.cancelledInboundMessageIds).toEqual([
          edited.messageId,
        ]);
        expect(
          fixture.model
            .agentPrompts()
            .flatMap((prompt) => messageTexts(prompt))
            .join("\n"),
        ).not.toContain("WEB-ORIGINAL");
      });
    });

    describe("turn-lifecycle:dashboard-stop-returns-queued-text", () => {
      it("returns the viewer's queued text with the stop", async () => {
        const { fixture, path, conversationId, release } =
          await runningConversation(engine);
        const queued = await post(fixture, `${path}/messages`, {
          idempotencyKey: "queued",
          message: "WEB-QUEUED",
        });
        const stop = stopConversationTurnResponseSchema.parse(
          await (
            await fixture.webRequest(`${path}/stop`, { method: "POST" })
          ).json(),
        );
        release();
        await fixture.drain();
        const detail = await (
          await fixture.webRequest(path, { method: "GET" })
        ).json();

        expect(stop).toMatchObject({
          conversationId,
          status: "requested",
          stoppedInboundMessageIds: [queued.messageId],
          stoppedMessages: [expect.objectContaining({ text: "WEB-QUEUED" })],
        });
        expect(detail).toMatchObject({ status: "stopped" });
        // The stop gives the text back, so the transcript does not show it.
        const shown = (await fixture.events(conversationId)).flatMap((event) =>
          event.type === "message" ? [String(event.payload["text"])] : [],
        );
        expect(shown).not.toContain("WEB-QUEUED");
      });
    });
  },
);
