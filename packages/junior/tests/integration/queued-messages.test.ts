import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { acceptedThreadMessageSchema } from "@/api/schema";
import { juniorInboxItems, juniorTurnInbox } from "@/db/schema";
import { stopThreadTurnResponseSchema } from "@/threads/schema/stop";
import {
  cancelThreadPendingMessagesResponseSchema,
  threadDetailWithMailboxReportSchema,
  threadPendingMessagesReportSchema,
} from "@/threads/schema/pending-messages";
import { heldReply, messageTexts } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { createEngineFixture } from "../fixtures/engine";

const testApp = useAppContext();

const SLACK_THREAD_TS = "1712345.000300";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

async function post(fixture: Fixture, path: string, body: unknown) {
  const response = await fixture.webRequest(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return acceptedThreadMessageSchema.parse(await response.json());
}

const threadPath = (id: string) => `/api/threads/${encodeURIComponent(id)}`;

async function runningThread() {
  const fixture = await createEngineFixture();
  const step = heldReply({
    text: "",
    toolCalls: [{ name: "systemTime", arguments: {} }],
  });
  fixture.model.reply(step, "FIRST-DONE");
  const first = await post(fixture, "/api/threads", {
    idempotencyKey: "first",
    message: "WEB-FIRST",
    visibility: "private",
  });
  await step.requested;
  return {
    fixture,
    path: threadPath(first.threadId),
    threadId: first.threadId,
    release: step.release,
  };
}

async function pendingReport(
  fixture: Fixture,
  path: string,
  viewerEmail?: string,
) {
  const response = await fixture.webRequest(
    `${path}/queued-messages`,
    { method: "GET" },
    viewerEmail,
  );
  return threadPendingMessagesReportSchema.parse(await response.json());
}

async function threadDetail(fixture: Fixture, path: string) {
  const response = await fixture.webRequest(path, { method: "GET" });
  return z.object({ status: z.string() }).parse(await response.json());
}

const fileMessage = (fixture: Fixture, ts: string, threadTs: string) => ({
  user: "U0TEST",
  ts: fixture.slackTs(ts),
  event_ts: fixture.slackTs(ts),
  thread_ts: fixture.slackTs(threadTs),
  files: [
    {
      id: "F0SHOT",
      name: "shot.png",
      mimetype: "image/png",
      url_private: "https://files.slack.com/shot.png",
      size: 10,
    },
  ],
});

const cancelInit = (body: unknown): RequestInit => ({
  method: "DELETE",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe("queued messages", { timeout: 60_000 }, () => {
  describe("turn-lifecycle:pending-messages-list", () => {
    it("lists unread messages, redacted for a non-participant", async () => {
      const { fixture, path, release } = await runningThread();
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
      const detail = threadDetailWithMailboxReportSchema.parse(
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
      const fixture = await createEngineFixture();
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
      await fixture.slackEvent({
        ...fileMessage(fixture, "1712345.000500", SLACK_THREAD_TS),
        type: "app_mention",
        channel: "C0TEST",
        text: "<@U0BOT>",
      });
      const report = await pendingReport(
        fixture,
        threadPath(fixture.threadId(SLACK_THREAD_TS)),
      );
      step.release();
      await fixture.drain();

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
          messageId: (await fixture.events(fixture.threadId(SLACK_THREAD_TS)))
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
          text: "SLACK-QUEUED",
        },
        expect.objectContaining({
          source: "slack",
          text: "[non-text message]",
        }),
      ]);
    });

    it("lists and runs a message saved with payload keys that no release knows now", async () => {
      const fixture = await createEngineFixture();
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
      const unknownKeys = {
        compat__slackText: "OLD-TEXT",
        compat__heldMessageMeta: { explicitMention: true },
        madeUpKey: "MADE-UP",
      };
      await testApp()
        .sql.db()
        .update(juniorTurnInbox)
        .set({
          payload: sql`${juniorTurnInbox.payload} || ${JSON.stringify(unknownKeys)}::jsonb`,
        });
      const path = threadPath(fixture.threadId(SLACK_THREAD_TS));
      const waiting = await pendingReport(fixture, path);
      step.release();
      await fixture.drain();
      const after = await pendingReport(fixture, path);

      expect(waiting.messages.map(({ text }) => text)).toEqual([
        "SLACK-QUEUED",
      ]);
      expect(after.messages).toEqual([]);
      expect(
        fixture.model
          .agentPrompts()
          .flatMap((prompt) => messageTexts(prompt))
          .join("\n"),
      ).toContain("SLACK-QUEUED");
    });

    it("lists a direct message with only a file, redacted for a non-participant", async () => {
      const fixture = await createEngineFixture();
      const step = heldReply({
        text: "",
        toolCalls: [{ name: "systemTime", arguments: {} }],
      });
      fixture.model.reply(step, "FIRST-DONE", "NEXT-DONE");
      await fixture.directMessage({ text: "DM-FIRST", ts: SLACK_THREAD_TS });
      await step.requested;
      await fixture.slackEvent({
        ...fileMessage(fixture, "1712345.000400", SLACK_THREAD_TS),
        type: "message",
        subtype: "file_share",
        channel: "D0TEST",
        channel_type: "im",
        text: "",
      });
      const report = await pendingReport(
        fixture,
        threadPath(`slack:D0TEST:${fixture.slackTs(SLACK_THREAD_TS)}`),
        "mallory@example.com",
      );
      step.release();
      await fixture.drain();

      expect(report.messages).toEqual([
        {
          createdAt: expect.any(String),
          delivery: "defer",
          inboundMessageId: expect.any(String),
          messageId: expect.any(String),
          receivedAt: expect.any(String),
          redacted: true,
          role: "user",
          source: "slack",
        },
      ]);
    });

    it("links a waiting Inbox answer to its item, redacted for a non-participant", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply(
        {
          text: "",
          toolCalls: [
            {
              name: "askUserQuestion",
              arguments: {
                questions: [
                  {
                    question: "Ship it?",
                    header: "Ship",
                    options: [
                      { label: "Ship", description: "Ship now." },
                      { label: "Hold", description: "Wait a day." },
                    ],
                  },
                ],
              },
            },
          ],
        },
        { text: "", toolCalls: [{ name: "noReply", arguments: {} }] },
      );
      const { threadId } = await post(fixture, "/api/threads", {
        idempotencyKey: "ask",
        message: "Can we ship?",
        visibility: "private",
      });
      await fixture.drain();
      const [item] = await testApp()
        .sql.db()
        .select({ id: juniorInboxItems.id })
        .from(juniorInboxItems)
        .where(eq(juniorInboxItems.ownerId, threadId));
      const step = heldReply({
        text: "",
        toolCalls: [{ name: "systemTime", arguments: {} }],
      });
      fixture.model.reply(step, "BUSY-DONE", "ANSWER-DONE");
      const path = threadPath(threadId);
      await post(fixture, `${path}/messages`, {
        idempotencyKey: "busy",
        message: "WEB-BUSY",
      });
      await step.requested;
      await fixture.webRequest(`/api/inbox-items/${item!.id}/actions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "submit",
          answer: { values: { q1: ["Ship"] } },
        }),
      });
      const own = await pendingReport(fixture, path);
      const stranger = await pendingReport(
        fixture,
        path,
        "mallory@example.com",
      );
      step.release();
      await fixture.drain();

      expect(own.messages).toEqual([
        expect.objectContaining({
          reviewItemChange: { kind: "submitted", reviewItemId: item!.id },
          text: expect.stringContaining('answered inbox item "Ship it?"'),
        }),
      ]);
      expect(stranger.messages).toEqual([
        {
          createdAt: expect.any(String),
          delivery: "defer",
          inboundMessageId: expect.any(String),
          messageId: expect.any(String),
          receivedAt: expect.any(String),
          redacted: true,
          role: "user",
          source: "web",
        },
      ]);
    });
  });

  describe("turn-lifecycle:cancel-queued", () => {
    it("drops the messages queued up to the snapshot and runs on", async () => {
      const { fixture, path, threadId, release } = await runningThread();
      const dropped = await post(fixture, `${path}/messages`, {
        idempotencyKey: "dropped",
        message: "WEB-DROPPED",
      });
      const { generatedAt } = await pendingReport(fixture, path);
      const kept = await post(fixture, `${path}/messages`, {
        idempotencyKey: "kept",
        message: "WEB-KEPT",
      });

      await expect(
        fixture.dashboardRequest(
          "mallory@example.com",
          `${path}/queued-messages`,
          cancelInit({ receivedBefore: generatedAt }),
        ),
      ).rejects.toThrow(/returned 404/);
      const cancelled = cancelThreadPendingMessagesResponseSchema.parse(
        await (
          await fixture.webRequest(
            `${path}/queued-messages`,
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
        threadId,
      });
      expect(pending.messages.map((message) => message.messageId)).toEqual([
        kept.messageId,
      ]);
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
      const fixture = await createEngineFixture();
      let path = "";
      let statusBefore = "";
      await fixture.together(async () => {
        const first = await post(fixture, "/api/threads", {
          idempotencyKey: "only",
          message: "WEB-ONLY",
          visibility: "private",
        });
        path = threadPath(first.threadId);
        statusBefore = (await threadDetail(fixture, path)).status;
        await fixture.webRequest(
          `${path}/queued-messages`,
          cancelInit({ inboundMessageIds: [first.messageId] }),
        );
      });
      await fixture.drain();

      expect(statusBefore).toBe("working");
      expect((await threadDetail(fixture, path)).status).toBe("idle");
      expect(fixture.model.agentPrompts()).toHaveLength(0);
    });
  });

  describe("turn-lifecycle:edit-queued", () => {
    it("takes an edited message out of the queue unread", async () => {
      const { fixture, path, release } = await runningThread();
      const edited = await post(fixture, `${path}/messages`, {
        idempotencyKey: "edited",
        message: "WEB-ORIGINAL",
      });
      const before = await pendingReport(fixture, path);
      const cancelled = cancelThreadPendingMessagesResponseSchema.parse(
        await (
          await fixture.webRequest(
            `${path}/queued-messages`,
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
      expect(cancelled.cancelledInboundMessageIds).toEqual([edited.messageId]);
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
      const { fixture, path, threadId, release } = await runningThread();
      const queued = await post(fixture, `${path}/messages`, {
        idempotencyKey: "queued",
        message: "WEB-QUEUED",
      });
      const stop = stopThreadTurnResponseSchema.parse(
        await (
          await fixture.webRequest(`${path}/stop`, { method: "POST" })
        ).json(),
      );
      release();
      await fixture.drain();
      const detail = await (
        await fixture.webRequest(path, { method: "GET" })
      ).json();
      const afterStop = await pendingReport(fixture, path);
      fixture.model.reply("NEXT-DONE");
      await post(fixture, `${path}/messages`, {
        idempotencyKey: "next",
        message: "WEB-NEXT",
      });
      await fixture.drain();
      const afterNext = await pendingReport(fixture, path);

      expect(stop).toMatchObject({
        threadId,
        status: "requested",
        stoppedInboundMessageIds: [queued.messageId],
        stoppedMessages: [expect.objectContaining({ text: "WEB-QUEUED" })],
      });
      expect(detail).toMatchObject({ status: "stopped" });
      const shown = (await fixture.events(threadId)).flatMap((event) =>
        event.type === "message" ? [String(event.payload["text"])] : [],
      );
      expect(shown).not.toContain("WEB-QUEUED");
      expect(afterStop.messages).toEqual([]);
      expect(afterNext.messages).toEqual([]);
    });
  });
});
