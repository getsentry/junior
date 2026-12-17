import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import { cancelThreadPendingMessagesResponseSchema } from "@/api/schema";
import { createAndEnqueueThread } from "@/threads/web-input";
import { appendInboundMessage, getThread } from "@/chat/task-execution/store";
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
import { useAcceptingQueue } from "../../../fixtures/accepting-queue";

const queueUrl = useAcceptingQueue();
const testApp = useAppContext(() => ({
  options: { queue: { apiUrl: queueUrl() } },
}));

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
