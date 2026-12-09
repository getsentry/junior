import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import { readConversationDetail } from "@/conversations/detail";
import type { JuniorApiEnv } from "@/api/route";
import { updateConversationResponseSchema } from "@/api/schema";
import { isConversationDeliveryPaused } from "@/conversations/delivery-pause";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import {
  juniorConversationParticipants,
  juniorConversations,
} from "@/db/schema";
import { eq } from "drizzle-orm";
import { slackApiOutbox } from "../../../fixtures/slack-api-outbox";
import { buildJuniorSqlConversation } from "../../../fixtures/sql";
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
  conversationId: string,
  paused: boolean,
) {
  return app.request(
    `http://localhost/api/conversations/${encodeURIComponent(conversationId)}`,
    {
      body: JSON.stringify({ deliveryPaused: paused }),
      headers: { "content-type": "application/json" },
      method: "PATCH",
    },
  );
}

describe("conversation delivery API", () => {
  it("lets a participant detach a Slack thread conversation and attach it again", async () => {
    const conversationId = "slack:C123:1700000000.000100";
    const webConversationId = "local:test:delivery";
    const store = testApp().stores.conversations;
    await store.recordActivity({
      conversationId,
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
      conversationId: webConversationId,
      destination: { platform: "local", conversationId: webConversationId },
      nowMs: 1_000,
      source: "internal",
      visibility: "public",
    });
    const owner = await authenticatedApi("detacher@example.com");
    const reader = await authenticatedApi("reader@example.com");
    await testApp()
      .sql.db()
      .insert(juniorConversationParticipants)
      .values(
        [conversationId, webConversationId].map((rootConversationId) => ({
          lastMessageAt: new Date(1_000),
          rootConversationId,
          userId: owner.viewer.id,
        })),
      );

    // Only participants see and change it, and only with a Slack thread.
    expect((await setDelivery(reader.app, conversationId, true)).status).toBe(
      404,
    );
    expect((await setDelivery(owner.app, webConversationId, true)).status).toBe(
      409,
    );
    await expect(
      readConversationDetail(testApp(), conversationId, {
        viewer: reader.viewer,
      }),
    ).resolves.not.toHaveProperty("deliveryPaused");
    await expect(
      readConversationDetail(testApp(), webConversationId, {
        viewer: owner.viewer,
      }),
    ).resolves.not.toHaveProperty("deliveryPaused");
    await expect(
      readConversationDetail(testApp(), conversationId, {
        viewer: owner.viewer,
      }),
    ).resolves.toMatchObject({ deliveryPaused: false });

    queueSlackApiResponse("chat.postMessage", {
      body: chatPostMessageOk({ channel: "C123", ts: "1700000000.000200" }),
    });
    const detached = await setDelivery(owner.app, conversationId, true);
    expect(detached.status).toBe(200);
    expect(
      updateConversationResponseSchema.parse(await detached.json()),
    ).toEqual({ deliveryPaused: true });
    await expect(
      isConversationDeliveryPaused(testApp(), conversationId),
    ).resolves.toBe(true);
    await expect(
      readConversationDetail(testApp(), conversationId, {
        viewer: owner.viewer,
      }),
    ).resolves.toMatchObject({ deliveryPaused: true });
    // The feed row has it too, so a row menu opens with every row.
    const feed = (await (
      await owner.app.request("http://localhost/api/conversations")
    ).json()) as { conversations: { conversationId: string }[] };
    expect(
      feed.conversations.find((row) => row.conversationId === conversationId),
    ).toMatchObject({ deliveryPaused: true });

    // The thread hears about the detach once, not on a repeat request.
    expect((await setDelivery(owner.app, conversationId, true)).status).toBe(
      200,
    );
    expect(slackApiOutbox.messages()).toHaveLength(1);
    expect(slackApiOutbox.messages()[0]?.params).toMatchObject({
      channel: "C123",
      text: expect.stringContaining("detached this conversation from Slack"),
      thread_ts: "1700000000.000100",
    });

    expect((await setDelivery(owner.app, conversationId, false)).status).toBe(
      200,
    );
    await expect(
      isConversationDeliveryPaused(testApp(), conversationId),
    ).resolves.toBe(false);
  });

  it("reads a pause from the root, also under a Lead", async () => {
    const lead = "local:test:delivery-lead";
    const thread = "local:test:delivery-thread";
    const task = "local:test:delivery-task";
    await testApp()
      .sql.db()
      .insert(juniorConversations)
      .values([
        buildJuniorSqlConversation({ conversationId: lead, kind: "lead" }),
        buildJuniorSqlConversation({
          conversationId: thread,
          parentConversationId: lead,
          rootConversationId: lead,
        }),
        buildJuniorSqlConversation({
          conversationId: task,
          kind: "task",
          parentConversationId: thread,
          rootConversationId: lead,
        }),
      ]);
    const pause = (conversationId: string, at: Date | null) =>
      testApp()
        .sql.db()
        .update(juniorConversations)
        .set({ deliveryPausedAt: at })
        .where(eq(juniorConversations.conversationId, conversationId));

    // A Lead's children are plain children, so its pause covers them.
    await pause(lead, new Date(1_000));
    await expect(isConversationDeliveryPaused(testApp(), thread)).resolves.toBe(
      true,
    );
    await expect(isConversationDeliveryPaused(testApp(), task)).resolves.toBe(
      true,
    );
  });
});
