import { getAppContext } from "@/app/context";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import { readConversationDetail } from "@/api/conversations/detail";
import type { JuniorApiEnv } from "@/api/route";
import {
  CONVERSATION_DETAIL_VERSION_HEADER,
  conversationDetailReportSchema,
  conversationEventPageSchema,
  conversationReadPositionSchema,
} from "@/api/schema";
import {
  closeDb,
  getConversationEventStore,
  getConversationStore,
} from "@/chat/db";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import {
  juniorConversationEvents,
  juniorConversationReadPositions,
  juniorIdentities,
} from "@/db/schema";

async function authenticatedApi(email: string) {
  const viewer = await resolveViewerUser(getAppContext(), email);
  if (!viewer) throw new Error(`missing viewer for ${email}`);
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  app.route("/", createJuniorApi({ app: getAppContext() }));
  return { app, viewer };
}

// Readers in these tests are not participants, so the Conversation is public.
async function recordConversation(
  conversationId: string,
  visibility: "private" | "public" = "public",
) {
  await getConversationStore().recordActivity({
    destination: { platform: "local" as const, conversationId },
    conversationId,
    nowMs: 1_000,
    source: "internal",
    title: "Read position",
    visibility,
  });
}

async function seedConversation(
  conversationId: string,
  eventCount: number,
  visibility?: "private" | "public",
) {
  await recordConversation(conversationId, visibility);
  await getAppContext()
    .sql.db()
    .insert(juniorConversationEvents)
    .values(
      Array.from({ length: eventCount }, (_, seq) => ({
        conversationId,
        createdAt: new Date(1_000 + seq),
        historyVersion: 0,
        payload: {
          content: `Message ${seq}`,
          provenance: {
            authority: "instruction",
            actor: { name: "event", platform: "system" },
          },
          timestamp: 1_000 + seq,
        },
        schemaVersion: 1,
        seq,
        type: "user_message",
      })),
    );
}

function putReadPosition(
  app: Hono<JuniorApiEnv>,
  conversationId: string,
  lastReadSeq: number,
) {
  return app.request(
    `http://localhost/api/conversations/${encodeURIComponent(conversationId)}/read-position`,
    {
      body: JSON.stringify({ lastReadSeq }),
      headers: { "content-type": "application/json" },
      method: "PUT",
    },
  );
}

describe("conversation read position API", () => {
  afterEach(async () => {
    await closeDb();
  });

  it("keeps one forward-only read position per viewer and shows it on detail", async () => {
    const conversationId = "local:test:read-position";
    await seedConversation(conversationId, 5);
    const { app, viewer } = await authenticatedApi("reader@example.com");
    const { viewer: otherViewer } = await authenticatedApi(
      "other-reader@example.com",
    );
    const opened = await app.request(
      `http://localhost/api/conversations/${encodeURIComponent(conversationId)}`,
    );
    expect(opened.status).toBe(200);
    const etag = opened.headers.get(CONVERSATION_DETAIL_VERSION_HEADER)!;

    const first = await putReadPosition(app, conversationId, 2);
    expect(first.status).toBe(200);
    expect(
      conversationReadPositionSchema.parse(await first.json()),
    ).toMatchObject({
      lastReadSeq: 2,
    });

    // Another device that reports an older place does not move it back.
    const older = await putReadPosition(app, conversationId, 1);
    expect(
      conversationReadPositionSchema.parse(await older.json()),
    ).toMatchObject({
      lastReadSeq: 2,
    });

    // A place after the last event stops at the last event.
    const ahead = await putReadPosition(app, conversationId, 99);
    expect(
      conversationReadPositionSchema.parse(await ahead.json()),
    ).toMatchObject({
      lastReadSeq: 4,
    });

    expect(
      conversationDetailReportSchema.parse(
        await readConversationDetail(getAppContext(), conversationId, {
          viewer,
        }),
      ).readPosition,
    ).toEqual({ lastReadSeq: 4 });
    // The reader's client already has the stored position, so a poll after
    // a read does not rebuild the detail.
    const poll = await app.request(
      `http://localhost/api/conversations/${encodeURIComponent(conversationId)}`,
      { headers: { [CONVERSATION_DETAIL_VERSION_HEADER]: etag } },
    );
    expect(poll.status).toBe(304);
    expect(
      conversationDetailReportSchema.parse(
        await readConversationDetail(getAppContext(), conversationId, {
          viewer: otherViewer,
        }),
      ).readPosition,
    ).toBeUndefined();
  });

  it("pages both ways from a read position that is older than the latest page", async () => {
    const conversationId = "local:test:read-position-paging";
    await recordConversation(conversationId);
    await getConversationEventStore().append(
      conversationId,
      Array.from({ length: 30 }, (_, seq) => ({
        createdAtMs: 1_000 + seq,
        data: {
          type: "message" as const,
          messageId: `message-${seq}`,
          role: "assistant" as const,
          text: `Message ${seq}`,
        },
      })),
    );
    const { app, viewer } = await authenticatedApi("reader@example.com");
    await putReadPosition(app, conversationId, 5);

    const detailResponse = await app.request(
      `http://localhost/api/conversations/${encodeURIComponent(conversationId)}?limit=10&unreadPage=true`,
    );
    expect(detailResponse.status).toBe(200);
    const detail = conversationDetailReportSchema.parse(
      await detailResponse.json(),
    );
    expect(detail.events.map((event) => event.seq)).toEqual(
      Array.from({ length: 10 }, (_, index) => 20 + index),
    );
    expect(detail.unreadCursor).toBeDefined();
    // Polls do not ask for the page around the read position.
    expect(
      conversationDetailReportSchema.parse(
        await readConversationDetail(getAppContext(), conversationId, {
          limit: 10,
          viewer,
        }),
      ).unreadPage,
    ).toBeUndefined();

    const readPage = async (query: string) => {
      const response = await app.request(
        `http://localhost/api/conversations/${encodeURIComponent(conversationId)}/events?${query}&limit=10`,
      );
      expect(response.status).toBe(200);
      return conversationEventPageSchema.parse(await response.json());
    };
    // The page around the read position ends half of its events with the
    // last read event. The unread events follow it.
    const unread = await readPage(
      `around=${encodeURIComponent(detail.unreadCursor!)}`,
    );
    expect(unread.events.map((event) => event.seq)).toEqual(
      Array.from({ length: 10 }, (_, index) => 1 + index),
    );
    // Detail brings the same page, so the reader needs no second request.
    expect({ ...detail.unreadPage, generatedAt: "" }).toEqual({
      ...unread,
      generatedAt: "",
    });
    const newer: number[] = [];
    let page = unread;
    while (true) {
      newer.push(...page.events.map((event) => event.seq));
      if (!page.nextCursor) break;
      page = await readPage(`after=${encodeURIComponent(page.nextCursor)}`);
    }
    expect(newer).toEqual(Array.from({ length: 29 }, (_, index) => 1 + index));

    const earlier = await readPage(
      `before=${encodeURIComponent(unread.previousCursor!)}`,
    );
    expect(earlier.events.map((event) => event.seq)).toEqual([0]);
    expect(earlier.previousCursor).toBeUndefined();

    // Once the reader is inside the latest page, it opens there.
    await putReadPosition(app, conversationId, 25);
    expect(
      conversationDetailReportSchema.parse(
        await readConversationDetail(getAppContext(), conversationId, {
          limit: 10,
          viewer,
        }),
      ).unreadCursor,
    ).toBeUndefined();
  });

  it("counts the viewer's own Messages as read", async () => {
    const conversationId = "local:test:read-position-own";
    await recordConversation(conversationId);
    const { app, viewer } = await authenticatedApi("reader@example.com");
    const { viewer: otherViewer } = await authenticatedApi(
      "other-reader@example.com",
    );
    // Each reader also writes from Slack, with an Identity linked to them.
    const identities = await getAppContext()
      .sql.db()
      .insert(juniorIdentities)
      .values(
        [viewer, otherViewer].map((user, index) => ({
          id: `identity-slack-${index}`,
          createdAt: new Date(1_000),
          kind: "user" as const,
          provider: "slack",
          providerSubjectId: `U${index}`,
          updatedAt: new Date(1_000),
          userId: user.id,
        })),
      )
      .returning({ id: juniorIdentities.id });
    const authorBySeq = new Map([
      [3, identities[0]!.id],
      [5, identities[1]!.id],
    ]);
    await getConversationEventStore().append(
      conversationId,
      Array.from({ length: 7 }, (_, seq) => {
        const authorIdentityId = authorBySeq.get(seq);
        return {
          createdAtMs: 1_000 + seq,
          data: {
            type: "message" as const,
            messageId: `message-${seq}`,
            text: `Message ${seq}`,
            ...(authorIdentityId
              ? { authorIdentityId, role: "user" as const }
              : { role: "assistant" as const }),
          },
        };
      }),
    );

    // The viewer wrote Message 3 after reading Message 1, so it and the rows
    // before it are not new. Message 5 is from someone else, so it is new.
    const reported = await putReadPosition(app, conversationId, 1);
    expect(
      conversationReadPositionSchema.parse(await reported.json()),
    ).toMatchObject({ lastReadSeq: 3 });
    expect(
      conversationDetailReportSchema.parse(
        await readConversationDetail(getAppContext(), conversationId, {
          viewer,
        }),
      ).readPosition,
    ).toEqual({ lastReadSeq: 3 });
    // A reader who has not opened the Conversation keeps no position.
    expect(
      conversationDetailReportSchema.parse(
        await readConversationDetail(getAppContext(), conversationId, {
          viewer: otherViewer,
        }),
      ).readPosition,
    ).toBeUndefined();
  });

  it("requires a viewer who may read the conversation", async () => {
    const conversationId = "local:test:read-position-missing";
    await seedConversation(conversationId, 1);

    const unauthenticated = await createJuniorApi({
      app: getAppContext(),
    }).request(
      `http://localhost/api/conversations/${encodeURIComponent(conversationId)}/read-position`,
      {
        body: JSON.stringify({ lastReadSeq: 0 }),
        headers: { "content-type": "application/json" },
        method: "PUT",
      },
    );
    expect(unauthenticated.status).toBe(401);

    const { app, viewer } = await authenticatedApi("reader@example.com");
    const missing = await putReadPosition(app, "local:test:no-such", 0);
    expect(missing.status).toBe(404);

    // A private Conversation that the reader is not in answers like a
    // missing one, and stores nothing.
    const privateConversationId = "local:test:read-position-private";
    await seedConversation(privateConversationId, 1, "private");
    const denied = await putReadPosition(app, privateConversationId, 0);
    expect(denied.status).toBe(404);
    expect(await denied.json()).toEqual(await missing.json());
    expect(
      await getAppContext()
        .sql.db()
        .select()
        .from(juniorConversationReadPositions)
        .where(eq(juniorConversationReadPositions.userId, viewer.id)),
    ).toEqual([]);
  });
});
