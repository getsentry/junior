import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import {
  cancelThreadPendingMessagesResponseSchema,
  threadPendingMessagesReportSchema,
} from "@/api/schema";
import {
  appendAndEnqueueWebMessage,
  createAndEnqueueThread,
} from "@/threads/web-input";
import {
  appendInboundMessage,
  getThread,
  releaseThreadWork,
  startThreadWork,
} from "@/chat/task-execution/store";
import { createThreadFixture } from "../../../fixtures/thread";
import { signedInViewer } from "../../../fixtures/user";
import {
  createThreadWorkSlackHarness,
  THREAD_ID,
  SLACK_DESTINATION,
} from "../../../fixtures/thread-work";
import { slackApiOutbox } from "../../../fixtures/slack-api-outbox";
import { cancelThreadPendingMessagesForViewer } from "@/threads/cancel-pending-messages";
import { useAppContext } from "../../../fixtures/app-context";
import { useMainTurnEngine } from "../../../fixtures/main-turn-engine";

useMainTurnEngine();

const testApp = useAppContext();

describe("conversation cancel pending messages API", () => {
  it("clears a queued Slack receipt when a participant cancels it", async () => {
    const { actor, threadStore } = await createThreadFixture(testApp());
    const harness = await createThreadWorkSlackHarness(testApp());
    const threadId = THREAD_ID;
    await threadStore.recordActivity({
      actor: { email: actor.email },
      threadId,
      destination: SLACK_DESTINATION,
      nowMs: Date.now(),
      source: "slack",
      visibility: "public",
    });
    await harness.send();
    expect(slackApiOutbox.reactionAdds()).toHaveLength(1);
    const result = await cancelThreadPendingMessagesForViewer(
      testApp(),
      await signedInViewer(testApp(), "alice@example.com"),
      threadId,
    );
    expect(result.cancelledCount).toBe(1);
    expect(slackApiOutbox.reactionRemovals()[0]?.params).toMatchObject({
      channel: "C123",
      timestamp: "1712345.0001",
      name: "eyes",
    });
  });

  it("cancels accepted web mailbox rows for participants", async () => {
    const { actor, threadStore, queue, state } =
      await createThreadFixture(testApp());
    const created = await createAndEnqueueThread(
      testApp(),
      {
        actor,
        idempotencyKey: "cancel-root",
        message: "first",
      },
      { threadStore, queue, state },
    );
    const continued = await appendAndEnqueueWebMessage(
      testApp(),
      {
        actor,
        threadId: created.threadId,
        idempotencyKey: "cancel-second",
        message: "second",
      },
      { threadStore, queue, state },
    );

    const lease = await startThreadWork(testApp(), {
      threadId: created.threadId,
      nowMs: 2_000,
      state,
    });
    expect(lease.status).toBe("acquired");
    if (lease.status !== "acquired") throw new Error("Expected work lease");
    await releaseThreadWork(testApp(), {
      threadId: created.threadId,
      leaseToken: lease.leaseToken,
      nowMs: 3_000,
      state,
    });
    await expect(
      getThread({ threadId: created.threadId, state }),
    ).resolves.toMatchObject({
      execution: { runId: expect.any(String), status: "pending" },
    });

    const app = new Hono<{ Variables: JuniorApiVariables }>();
    app.use("*", async (context, next) => {
      context.set("viewer", await signedInViewer(testApp(), actor.email));
      await next();
    });
    app.route("/", createJuniorApi({ app: testApp() }));

    const response = await app.request(
      `http://localhost/api/threads/${encodeURIComponent(created.threadId)}/queued-messages`,
      {
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
        method: "DELETE",
      },
    );
    expect(response.status).toBe(200);
    const cancelled = cancelThreadPendingMessagesResponseSchema.parse(
      await response.json(),
    );
    expect(cancelled.threadId).toBe(created.threadId);
    expect(cancelled.cancelledCount).toBe(2);
    expect(cancelled.cancelledInboundMessageIds.sort()).toEqual(
      [created.messageId, continued.messageId].sort(),
    );

    const pending = await app.request(
      `http://localhost/api/threads/${encodeURIComponent(created.threadId)}/queued-messages`,
    );
    expect(pending.status).toBe(200);
    const report = threadPendingMessagesReportSchema.parse(
      await pending.json(),
    );
    expect(report.messages).toEqual([]);

    const work = await getThread({
      threadId: created.threadId,
      state,
    });
    expect(work?.execution.pendingMessages).toEqual([]);
    expect(work?.execution.status).toBe("idle");
    expect(work?.execution.retryCount).toBe(0);
    expect(work?.execution.runId).toBeUndefined();
    expect(work?.execution.inboundMessageIds).toEqual(
      expect.arrayContaining([created.messageId, continued.messageId]),
    );
  });

  it("keeps messages received after the requested snapshot", async () => {
    const { actor, threadStore, queue, state } =
      await createThreadFixture(testApp());
    const created = await createAndEnqueueThread(
      testApp(),
      {
        actor,
        idempotencyKey: "cancel-snapshot-root",
        message: "first",
      },
      { threadStore, nowMs: 1_000, queue, state },
    );
    const later = await appendAndEnqueueWebMessage(
      testApp(),
      {
        actor,
        threadId: created.threadId,
        idempotencyKey: "cancel-snapshot-later",
        message: "later",
      },
      { threadStore, nowMs: 3_000, queue, state },
    );

    const app = new Hono<{ Variables: JuniorApiVariables }>();
    app.use("*", async (context, next) => {
      context.set("viewer", await signedInViewer(testApp(), actor.email));
      await next();
    });
    app.route("/", createJuniorApi({ app: testApp() }));

    const response = await app.request(
      `http://localhost/api/threads/${encodeURIComponent(created.threadId)}/queued-messages`,
      {
        body: JSON.stringify({
          inboundMessageIds: [created.messageId, later.messageId],
          receivedBefore: new Date(2_000).toISOString(),
        }),
        headers: { "content-type": "application/json" },
        method: "DELETE",
      },
    );
    expect(response.status).toBe(200);
    const cancelled = cancelThreadPendingMessagesResponseSchema.parse(
      await response.json(),
    );
    expect(cancelled.cancelledInboundMessageIds).toEqual([created.messageId]);

    const work = await getThread({
      threadId: created.threadId,
      state,
    });
    expect(
      work?.execution.pendingMessages.map(
        (message) => message.inboundMessageId,
      ),
    ).toEqual([later.messageId]);
    expect(work?.execution.status).toBe("pending");
  });

  it("rejects cancel from non-participants", async () => {
    const { actor, threadStore, queue, state } =
      await createThreadFixture(testApp());
    const created = await createAndEnqueueThread(
      testApp(),
      {
        actor,
        idempotencyKey: "cancel-forbidden",
        message: "secret",
        visibility: "private",
      },
      { threadStore, queue, state },
    );

    const app = new Hono<{ Variables: JuniorApiVariables }>();
    app.use("*", async (context, next) => {
      context.set(
        "viewer",
        await signedInViewer(testApp(), "stranger@example.com"),
      );
      await next();
    });
    app.route("/", createJuniorApi({ app: testApp() }));

    const response = await app.request(
      `http://localhost/api/threads/${encodeURIComponent(created.threadId)}/queued-messages`,
      {
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
        method: "DELETE",
      },
    );
    expect(response.status).toBe(404);

    const work = await getThread({
      threadId: created.threadId,
      state,
    });
    expect(work?.execution.pendingMessages).toHaveLength(1);
  });

  it("keeps internal mailbox work when cancelling human-facing rows", async () => {
    const { actor, threadStore, queue, state } =
      await createThreadFixture(testApp());
    const created = await createAndEnqueueThread(
      testApp(),
      {
        actor,
        idempotencyKey: "cancel-keep-internal-root",
        message: "human",
      },
      { threadStore, queue, state },
    );

    const existing = await getThread({
      threadId: created.threadId,
      state,
    });
    await appendInboundMessage(testApp(), {
      message: {
        threadId: created.threadId,
        createdAtMs: Date.now(),
        delivery: "defer",
        ...(existing?.destination
          ? { destination: existing.destination }
          : undefined),
        inboundMessageId: "internal:keep-me",
        input: {
          authorId: "system",
          text: "internal wake",
        },
        receivedAtMs: Date.now(),
        source: "internal",
      },
      state,
    });

    const app = new Hono<{ Variables: JuniorApiVariables }>();
    app.use("*", async (context, next) => {
      context.set("viewer", await signedInViewer(testApp(), actor.email));
      await next();
    });
    app.route("/", createJuniorApi({ app: testApp() }));

    const response = await app.request(
      `http://localhost/api/threads/${encodeURIComponent(created.threadId)}/queued-messages`,
      {
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
        method: "DELETE",
      },
    );
    expect(response.status).toBe(200);
    const cancelled = cancelThreadPendingMessagesResponseSchema.parse(
      await response.json(),
    );
    expect(cancelled.cancelledInboundMessageIds).toEqual([created.messageId]);

    const work = await getThread({
      threadId: created.threadId,
      state,
    });
    expect(
      work?.execution.pendingMessages.map((m) => m.inboundMessageId),
    ).toEqual(["internal:keep-me"]);
    expect(work?.execution.status).toBe("pending");
  });

  it("returns 404 for unknown conversations", async () => {
    await createThreadFixture(testApp());
    const app = new Hono<{ Variables: JuniorApiVariables }>();
    app.use("*", async (context, next) => {
      context.set(
        "viewer",
        await signedInViewer(testApp(), "owner@example.com"),
      );
      await next();
    });
    app.route("/", createJuniorApi({ app: testApp() }));

    const response = await app.request(
      "http://localhost/api/threads/missing/queued-messages",
      {
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
        method: "DELETE",
      },
    );
    expect(response.status).toBe(404);
  });
});
