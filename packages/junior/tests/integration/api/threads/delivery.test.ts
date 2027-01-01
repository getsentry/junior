import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import { readThreadDetail } from "@/threads/operations/thread-detail";
import type { JuniorApiEnv } from "@/operations/route-env";
import { updateThreadResponseSchema } from "@/api/schema";
import { isThreadDeliveryPaused } from "@/threads/delivery-pause";
import { resolveViewerUser } from "@/chat/identities/viewer";
import { juniorThreadParticipants, juniorThreads } from "@/db/schema";
import { eq } from "drizzle-orm";
import { slackApiOutbox } from "../../../fixtures/slack-api-outbox";
import { buildJuniorSqlThread } from "../../../fixtures/sql";
import { chatPostMessageOk } from "../../../fixtures/slack/factories/api";
import { queueSlackApiResponse } from "../../../msw/handlers/slack-api";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

async function authenticatedApi(email: string) {
  const viewer = await resolveViewerUser(testApp(), email);
  if (!viewer) throw new Error(`missing viewer for ${email}`);
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  app.route("/", createJuniorApi({ app: testApp() }));
  return { app, viewer };
}

function setDelivery(
  app: Hono<JuniorApiEnv>,
  threadId: string,
  paused: boolean,
) {
  return app.request(
    `http://localhost/api/threads/${encodeURIComponent(threadId)}`,
    {
      body: JSON.stringify({ deliveryPaused: paused }),
      headers: { "content-type": "application/json" },
      method: "PATCH",
    },
  );
}

async function readDeliveryState(
  app: Hono<JuniorApiEnv>,
  threadId: string,
): Promise<boolean | undefined> {
  const response = await app.request(
    `http://localhost/api/threads/${encodeURIComponent(threadId)}/state`,
  );
  expect(response.status).toBe(200);
  const { thread } = (await response.json()) as {
    thread: { deliveryPaused?: boolean };
  };
  return thread.deliveryPaused;
}

describe("conversation delivery API", () => {
  it("lets a participant detach a Slack thread conversation and attach it again", async () => {
    const threadId = "slack:C123:1700000000.000100";
    const webThreadId = "local:test:delivery";
    const store = testApp().stores.threads;
    await store.recordActivity({
      threadId,
      destination: { platform: "slack", teamId: "T123", channelId: "C123" },
      nowMs: 1_000,
      sessionSource: {
        kind: "slack",
        visibility: "public",
        teamId: "T123",
        channelId: "C123",
        threadTs: "1700000000.000100",
      },
      source: "slack",
      visibility: "public",
    });
    await store.recordActivity({
      threadId: webThreadId,
      destination: { platform: "local", threadId: webThreadId },
      nowMs: 1_000,
      source: "internal",
      visibility: "public",
    });
    const owner = await authenticatedApi("detacher@example.com");
    const reader = await authenticatedApi("reader@example.com");
    await testApp()
      .sql.db()
      .insert(juniorThreadParticipants)
      .values(
        [threadId, webThreadId].map((rootThreadId) => ({
          lastMessageAt: new Date(1_000),
          rootThreadId,
          userId: owner.viewer.id,
        })),
      );

    expect((await setDelivery(reader.app, threadId, true)).status).toBe(404);
    expect((await setDelivery(owner.app, webThreadId, true)).status).toBe(409);
    await expect(
      readThreadDetail(testApp(), threadId, {
        viewer: reader.viewer,
      }),
    ).resolves.not.toHaveProperty("deliveryPaused");
    await expect(
      readThreadDetail(testApp(), webThreadId, {
        viewer: owner.viewer,
      }),
    ).resolves.not.toHaveProperty("deliveryPaused");
    await expect(
      readThreadDetail(testApp(), threadId, {
        viewer: owner.viewer,
      }),
    ).resolves.toMatchObject({ deliveryPaused: false });

    await expect(readDeliveryState(owner.app, threadId)).resolves.toBe(false);
    await expect(
      readDeliveryState(owner.app, webThreadId),
    ).resolves.toBeUndefined();

    queueSlackApiResponse("chat.postMessage", {
      body: chatPostMessageOk({ channel: "C123", ts: "1700000000.000200" }),
    });
    const detached = await setDelivery(owner.app, threadId, true);
    expect(detached.status).toBe(200);
    expect(updateThreadResponseSchema.parse(await detached.json())).toEqual({
      deliveryPaused: true,
    });
    await expect(isThreadDeliveryPaused(testApp(), threadId)).resolves.toBe(
      true,
    );
    await expect(
      readThreadDetail(testApp(), threadId, {
        viewer: owner.viewer,
      }),
    ).resolves.toMatchObject({ deliveryPaused: true });
    await expect(readDeliveryState(owner.app, threadId)).resolves.toBe(true);
    const feed = (await (
      await owner.app.request("http://localhost/api/threads")
    ).json()) as { threads: { threadId: string }[] };
    expect(feed.threads.find((row) => row.threadId === threadId)).toMatchObject(
      { deliveryPaused: true },
    );

    expect((await setDelivery(owner.app, threadId, true)).status).toBe(200);
    expect(slackApiOutbox.messages()).toHaveLength(1);
    expect(slackApiOutbox.messages()[0]?.params).toMatchObject({
      channel: "C123",
      text: expect.stringContaining("detached this conversation from Slack"),
      thread_ts: "1700000000.000100",
    });

    expect((await setDelivery(owner.app, threadId, false)).status).toBe(200);
    await expect(isThreadDeliveryPaused(testApp(), threadId)).resolves.toBe(
      false,
    );
  });

  it("reads a pause from the root, also under a Lead", async () => {
    const lead = "local:test:delivery-lead";
    const thread = "local:test:delivery-thread";
    const task = "local:test:delivery-task";
    await testApp()
      .sql.db()
      .insert(juniorThreads)
      .values([
        buildJuniorSqlThread({ threadId: lead, kind: "lead" }),
        buildJuniorSqlThread({
          threadId: thread,
          parentThreadId: lead,
          rootThreadId: lead,
        }),
        buildJuniorSqlThread({
          threadId: task,
          kind: "task",
          parentThreadId: thread,
          rootThreadId: lead,
        }),
      ]);
    const pause = (threadId: string, at: Date | null) =>
      testApp()
        .sql.db()
        .update(juniorThreads)
        .set({ deliveryPausedAt: at })
        .where(eq(juniorThreads.threadId, threadId));

    await pause(lead, new Date(1_000));
    await expect(isThreadDeliveryPaused(testApp(), thread)).resolves.toBe(true);
    await expect(isThreadDeliveryPaused(testApp(), task)).resolves.toBe(true);
  });
});
