import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import {
  acceptedThreadMessageSchema,
  threadPendingMessagesReportSchema,
} from "@/api/schema";
import { createMemoryAttachmentStorage } from "@/chat/attachments/memory";
import { createAndEnqueueThread } from "@/threads/web-input";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import {
  startLocalVercelQueueServer,
  type LocalVercelQueueServer,
} from "@/chat/queue/local-server";
import {
  juniorThreadParticipants,
  juniorIdentities,
  juniorTurnInbox,
} from "@/db/schema";
import { createThreadFixture } from "../../../fixtures/thread";
import {
  SLACK_DESTINATION,
  createThreadWorkQueueTestAdapter,
} from "../../../fixtures/thread-work";
import { patchConfig } from "../../../fixtures/config";
import { signedInViewer } from "../../../fixtures/user";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

function apiFor(email: string): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    context.set("viewer", await signedInViewer(testApp(), email));
    await next();
  });
  app.route(
    "/",
    createJuniorApi({
      app: { ...testApp(), attachmentStorage: createMemoryAttachmentStorage() },
      conversationWorkQueue: createThreadWorkQueueTestAdapter(),
      waitUntil: () => undefined,
    }),
  );
  return app;
}

/** Join a public root, as the dashboard does. */
async function join(email: string, conversationId: string) {
  return await apiFor(email).request(
    `http://localhost/api/threads/${encodeURIComponent(conversationId)}/participants/me`,
    { method: "PUT" },
  );
}

describe("conversation messages API", () => {
  it("takes Messages only from Participants: a reader of a public conversation Joins first", async () => {
    const { actor, conversationStore, queue, state } =
      await createThreadFixture(testApp());
    const post = async (conversationId: string, idempotencyKey: string) =>
      await apiFor("newcomer@example.com").request(
        `http://localhost/api/threads/${encodeURIComponent(conversationId)}/messages`,
        {
          body: JSON.stringify({ idempotencyKey, message: "Can I help?" }),
          headers: { "content-type": "application/json" },
          method: "POST",
        },
      );

    const shared = await createAndEnqueueThread(
      testApp(),
      { actor, idempotencyKey: "join-public-root", message: "first" },
      { conversationStore, queue, state },
    );
    expect((await post(shared.threadId, "before-join")).status).toBe(403);
    expect((await join("newcomer@example.com", shared.threadId)).status).toBe(
      200,
    );
    const joined = await post(shared.threadId, "join-public");
    expect(joined.status).toBe(200);
    const accepted = acceptedThreadMessageSchema.parse(await joined.json());
    const pending = threadPendingMessagesReportSchema.parse(
      await (
        await apiFor("newcomer@example.com").request(
          `http://localhost/api/threads/${encodeURIComponent(shared.threadId)}/queued-messages`,
        )
      ).json(),
    );
    // A dashboard message steers the running Turn, like a Slack mention.
    expect(pending.messages).toContainEqual(
      expect.objectContaining({
        delivery: "interrupt",
        messageId: accepted.messageId,
        text: "Can I help?",
      }),
    );

    const secret = await createAndEnqueueThread(
      testApp(),
      {
        actor,
        idempotencyKey: "join-private-root",
        message: "first",
        visibility: "private",
      },
      { conversationStore, queue, state },
    );
    expect((await post(secret.threadId, "join-private")).status).toBe(403);
  });

  it("does not link a Slack root Actor to a person who posts from the dashboard", async () => {
    const { conversationStore } = await createThreadFixture(testApp());
    // Slack returned no email for the person who started these threads, so
    // their Slack Identity has no User.
    const starter = {
      platform: "slack" as const,
      slackUserId: "U0STARTER",
      teamId: SLACK_DESTINATION.teamId,
    };
    const posted = "slack:C123:1794290907.000001";
    const other = "slack:C123:1794290907.000002";
    for (const conversationId of [posted, other]) {
      await conversationStore.recordActivity({
        actor: starter,
        conversationId,
        destination: SLACK_DESTINATION,
        source: "slack",
        visibility: "public",
      });
    }

    expect((await join("newcomer@example.com", posted)).status).toBe(200);
    const response = await apiFor("newcomer@example.com").request(
      `http://localhost/api/threads/${encodeURIComponent(posted)}/messages`,
      {
        body: JSON.stringify({ idempotencyKey: "join-slack", message: "Hi" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    expect(response.status).toBe(200);

    const [starterIdentity] = await testApp()
      .sql.db()
      .select({
        email: juniorIdentities.email,
        userId: juniorIdentities.userId,
      })
      .from(juniorIdentities)
      .where(
        and(
          eq(juniorIdentities.provider, "slack"),
          eq(juniorIdentities.providerSubjectId, starter.slackUserId),
        ),
      );
    expect(starterIdentity).toEqual({ email: null, userId: null });
    const newcomer = await signedInViewer(testApp(), "newcomer@example.com");
    const newcomerRoots = await testApp()
      .sql.db()
      .select({
        rootConversationId: juniorThreadParticipants.rootConversationId,
      })
      .from(juniorThreadParticipants)
      .where(eq(juniorThreadParticipants.userId, newcomer.id));
    expect(newcomerRoots).not.toContainEqual({ rootConversationId: other });
  });

  it("shows a person that a dashboard conversation mentions by name", async () => {
    const { actor } = await createThreadFixture(testApp());
    await resolveActorIdentityId(testApp(), testApp().sql, {
      email: "cleo@example.com",
      fullName: "Cleo Person",
      platform: "slack",
      teamId: SLACK_DESTINATION.teamId,
      userId: "UCLEO1234",
    });
    const api = apiFor(actor.email);
    const created = acceptedThreadMessageSchema.parse(
      await (
        await api.request("http://localhost/api/threads", {
          body: JSON.stringify({
            idempotencyKey: "mention-name",
            message: "<@UCLEO1234> can you check this?",
          }),
          headers: { "content-type": "application/json" },
          method: "POST",
        })
      ).json(),
    );

    // A dashboard conversation is in no Slack workspace, so the mention
    // resolves from Junior's people.
    const pending = threadPendingMessagesReportSchema.parse(
      await (
        await api.request(
          `http://localhost/api/threads/${encodeURIComponent(created.threadId)}/queued-messages`,
        )
      ).json(),
    );
    expect(
      pending.messages.flatMap((message) => message.mentions ?? []),
    ).toEqual([
      expect.objectContaining({
        email: "cleo@example.com",
        fullName: "Cleo Person",
        slackUserId: "UCLEO1234",
      }),
    ]);
  });

  it("lets a REST client follow a sent Message the way an MCP client does", async () => {
    const { actor } = await createThreadFixture(testApp());
    const api = apiFor(actor.email);
    const created = await api.request("http://localhost/api/threads", {
      body: JSON.stringify({ idempotencyKey: "follow-rest", message: "Hi" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(created.status).toBe(200);
    const accepted = (await created.json()) as {
      cursor: string;
      messageId: string;
      pendingMessages?: Array<{ messageId: string }>;
      threadId: string;
    };
    expect(accepted.pendingMessages).toEqual([
      expect.objectContaining({ messageId: accepted.messageId }),
    ]);

    const thread = encodeURIComponent(accepted.threadId);
    const state = await api.request(
      `http://localhost/api/threads/${thread}/state?after=${encodeURIComponent(accepted.cursor)}&includeReasoning=true`,
    );
    expect(state.status).toBe(200);
    expect(await state.json()).toMatchObject({
      cursor: expect.any(String),
      messages: [],
      pendingMessages: [
        expect.objectContaining({ messageId: accepted.messageId }),
      ],
      thread: expect.objectContaining({ threadId: accepted.threadId }),
    });

    const messages = await api.request(
      `http://localhost/api/threads/${thread}/messages?limit=5`,
    );
    expect(messages.status).toBe(200);
    expect(await messages.json()).toEqual({ messages: [] });

    const invalid = await api.request(
      `http://localhost/api/threads/${thread}/state?after=bogus`,
    );
    expect(invalid.status).toBe(400);
  });
});

describe("conversation messages on the core Turn engine", () => {
  // Core publishes each Turn message to Vercel Queues. The server keeps them
  // with no consumer, so a test reads only the stored input.
  let queueServer: LocalVercelQueueServer;

  beforeAll(async () => {
    queueServer = await startLocalVercelQueueServer({ consumers: [] });
  });

  afterAll(async () => {
    await queueServer.close();
  });

  it("gives a core input the privacy of its dashboard conversation", async () => {
    const configured = patchConfig(testApp(), {
      turnEngine: "core",
      queue: { ...testApp().config.queue, apiUrl: queueServer.url.href },
    });
    const { actor, conversationStore, queue, state } =
      await createThreadFixture(configured);
    const sourceOf = async (visibility: "private" | "public") => {
      const { threadId: conversationId } = await createAndEnqueueThread(
        configured,
        {
          actor,
          idempotencyKey: `core-${visibility}`,
          message: "hello",
          visibility,
        },
        { conversationStore, queue, state },
      );
      const [input] = await configured.sql
        .db()
        .select({ source: juniorTurnInbox.source })
        .from(juniorTurnInbox)
        .where(eq(juniorTurnInbox.conversationId, conversationId));
      return input?.source;
    };

    await expect(sourceOf("private")).resolves.toMatchObject({
      kind: "web",
      visibility: "private",
    });
    await expect(sourceOf("public")).resolves.toMatchObject({
      kind: "web",
      visibility: "public",
    });
  });
});
