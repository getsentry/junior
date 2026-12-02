import { getAppContext } from "@/app/context";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import { readConversationDetail } from "@/api/conversations/detail";
import type { JuniorApiEnv } from "@/api/route";
import { closeDb, getConversationStore, getDb } from "@/chat/db";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { isConversationDeliveryPaused } from "@/chat/conversations/delivery-pause";
import { findSlackThreadOwnerId } from "@/chat/slack/thread-owner";
import { disconnectStateAdapter, getStateAdapter } from "@/chat/state/adapter";
import {
  recordConversationActivity,
  requestConversationWork,
} from "@/chat/task-execution/store";
import {
  juniorConversationParticipants,
  juniorConversations,
} from "@/db/schema";
import { patchConfig } from "../../../fixtures/config";
import {
  createConversationWorkQueueTestAdapter,
  createNoopSlackWebhookRuntime,
  createSlackAdapterFixture,
  handleSlackWebhookAndFlush,
  slackEnvelope,
  slackWebhookRequest,
} from "../../../fixtures/conversation-work";
import { slackApiOutbox } from "../../../fixtures/slack-api-outbox";
import { buildJuniorSqlConversation } from "../../../fixtures/sql";
import { chatPostMessageOk } from "../../../fixtures/slack/factories/api";
import { queueSlackApiResponse } from "../../../msw/handlers/slack-api";

async function authenticatedApi(email: string) {
  const viewer = await resolveViewerUser(email);
  if (!viewer) throw new Error(`missing viewer for ${email}`);
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  app.route("/", createJuniorApi({ app: getAppContext() }));
  return { app, viewer };
}

function publish(app: Hono<JuniorApiEnv>, conversationId: string) {
  return app.request(
    `http://localhost/api/conversations/${encodeURIComponent(conversationId)}/publish`,
    { method: "POST" },
  );
}

const readRows = (rootConversationId: string) =>
  getDb()
    .select({
      channelName: juniorConversations.channelName,
      conversationId: juniorConversations.conversationId,
      location: juniorConversations.location,
      visibility: juniorConversations.visibility,
    })
    .from(juniorConversations)
    .where(eq(juniorConversations.rootConversationId, rootConversationId))
    .orderBy(juniorConversations.conversationId);

const threadTs = "1700000000.000100";
const conversationId = `slack:G123:${threadTs}`;

/** A private Slack root that owns its thread and has one participant. */
async function seedPrivateSlackRoot() {
  const store = getConversationStore();
  await store.recordActivity({
    conversationId,
    destination: { platform: "slack", teamId: "T123", channelId: "G123" },
    nowMs: 1_000,
    sessionSource: {
      kind: "slack",
      visibility: "private",
      teamId: "T123",
      channelId: "G123",
      threadTs,
    },
    source: "slack",
    visibility: "private",
  });
  await store.claimProviderConversation({
    atMs: 1_000,
    conversationId,
    provider: "slack",
    providerConversationId: threadTs,
    providerDestinationId: "G123",
    providerTenantId: "T123",
  });
  await getDb()
    .update(juniorConversations)
    .set({ channelName: "secret-plans" })
    .where(eq(juniorConversations.conversationId, conversationId));
  const owner = await authenticatedApi("publisher@example.com");
  await getDb()
    .insert(juniorConversationParticipants)
    .values({
      lastMessageAt: new Date(1_000),
      rootConversationId: conversationId,
      userId: owner.viewer.id,
    });
  return owner;
}

async function mentionInThread(ts: string) {
  const queue = createConversationWorkQueueTestAdapter();
  const state = getStateAdapter();
  await state.connect();
  const slackAdapter = createSlackAdapterFixture();
  const response = await handleSlackWebhookAndFlush({
    request: slackWebhookRequest(
      slackEnvelope({ channel: "G123", threadTs, ts }),
    ),
    services: {
      app: getAppContext(),
      getSlackAdapter: () => slackAdapter,
      queue,
      runtime: createNoopSlackWebhookRuntime(),
      state,
    },
  });
  expect(response.status).toBe(200);
  return queue.queuedMessages();
}

describe("conversation publish API", () => {
  afterEach(async () => {
    await disconnectStateAdapter();
    await closeDb();
  });

  it("publishes without waiting for work, and ignores the old Slack copy", async () => {
    const owner = await seedPrivateSlackRoot();
    // Input that waits joins the history that becomes public.
    expect(await mentionInThread("1700000000.000150")).toEqual([
      expect.objectContaining({ conversationId }),
    ]);
    queueSlackApiResponse("chat.postMessage", {
      body: chatPostMessageOk({ channel: "G123", ts: "1700000000.000200" }),
    });
    expect((await publish(owner.app, conversationId)).status).toBe(200);

    // A Run that started in the thread still carries its Slack copy. Its
    // writes keep the new Destination and bring back no channel name.
    const slack = {
      platform: "slack" as const,
      teamId: "T123",
      channelId: "G123",
      threadTs,
    };
    await requestConversationWork({ conversationId, destination: slack });
    await recordConversationActivity({
      channelName: "secret-plans",
      conversationId,
      destination: slack,
    });
    expect(await readRows(conversationId)).toEqual([
      {
        channelName: null,
        conversationId,
        location: null,
        visibility: "public",
      },
    ]);
    // Its replies stay out of the thread.
    await expect(isConversationDeliveryPaused(conversationId)).resolves.toBe(
      true,
    );
  });

  it("makes a private Slack conversation public once and gives its thread to new work", async () => {
    patchConfig({ dashboard: { baseURL: "https://junior.example.com" } });
    const childId = `${conversationId}:task`;
    const owner = await seedPrivateSlackRoot();
    await getDb()
      .insert(juniorConversations)
      .values(
        buildJuniorSqlConversation({
          conversationId: childId,
          kind: "task",
          parentConversationId: conversationId,
          rootConversationId: conversationId,
          visibility: "private",
        }),
      );
    const reader = await authenticatedApi("outsider@example.com");
    await expect(
      readConversationDetail(conversationId, { viewer: owner.viewer }),
    ).resolves.toMatchObject({ canPublish: true });

    // Only a participant publishes, and a private root stays hidden.
    expect((await publish(reader.app, conversationId)).status).toBe(404);
    // Only the root publishes. Its tree follows.
    expect((await publish(owner.app, childId)).status).toBe(409);

    queueSlackApiResponse("chat.postMessage", {
      body: chatPostMessageOk({ channel: "G123", ts: "1700000000.000200" }),
    });
    const published = await publish(owner.app, conversationId);
    expect(published.status).toBe(200);
    expect(await published.json()).toEqual({ visibility: "public" });
    expect(await readRows(conversationId)).toEqual([
      {
        channelName: null,
        conversationId,
        location: null,
        visibility: "public",
      },
      {
        channelName: null,
        conversationId: childId,
        location: null,
        visibility: "public",
      },
    ]);
    const detail = await readConversationDetail(conversationId, {
      viewer: reader.viewer,
    });
    expect(detail).not.toHaveProperty("canPublish");
    expect(detail).not.toHaveProperty("deliveryPaused");

    // The thread hears once. A repeat publish changes nothing.
    expect((await publish(owner.app, conversationId)).status).toBe(200);
    const link = `https://junior.example.com/conversations/${encodeURIComponent(conversationId)}`;
    expect(slackApiOutbox.messages().map((call) => call.params)).toEqual([
      expect.objectContaining({
        channel: "G123",
        text: `${owner.viewer.displayName ?? owner.viewer.email} made this conversation public, so it is no longer linked to this thread. It continues in <${link}|the dashboard>. Mention me here to start a new conversation.`,
        thread_ts: threadTs,
      }),
    ]);

    // A new mention in the thread starts other work. It never reaches the
    // public conversation.
    const successorId = await findSlackThreadOwnerId({
      channelId: "G123",
      teamId: "T123",
      threadTs,
    });
    expect(successorId).toEqual(
      expect.not.stringMatching(`^${conversationId}$`),
    );
    expect(await mentionInThread("1700000000.000300")).toEqual([
      expect.objectContaining({ conversationId: successorId }),
    ]);
  });
});
