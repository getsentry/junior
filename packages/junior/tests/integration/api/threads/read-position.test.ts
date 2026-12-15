import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import { readThreadDetail } from "@/threads/detail";
import type { JuniorApiEnv } from "@/api/route";
import {
  THREAD_DETAIL_VERSION_HEADER,
  threadDetailReportSchema,
  threadEventPageSchema,
  threadReadPositionSchema,
} from "@/api/schema";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import {
  juniorThreadEvents,
  juniorThreadReadPositions,
  juniorIdentities,
} from "@/db/schema";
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

async function recordThread(
  threadId: string,
  visibility: "private" | "public" = "public",
) {
  await testApp().stores.conversations.recordActivity({
    destination: { platform: "local" as const, conversationId: threadId },
    conversationId: threadId,
    nowMs: 1_000,
    source: "internal",
    title: "Read position",
    visibility,
  });
}

async function seedThread(
  threadId: string,
  eventCount: number,
  visibility?: "private" | "public",
) {
  await recordThread(threadId, visibility);
  await testApp()
    .sql.db()
    .insert(juniorThreadEvents)
    .values(
      Array.from({ length: eventCount }, (_, seq) => ({
        conversationId: threadId,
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
  threadId: string,
  lastReadSeq: number,
) {
  return app.request(
    `http://localhost/api/threads/${encodeURIComponent(threadId)}/read-position`,
    {
      body: JSON.stringify({ lastReadSeq }),
      headers: { "content-type": "application/json" },
      method: "PUT",
    },
  );
}

describe("conversation read position API", () => {
  it("keeps one forward-only read position per viewer and shows it on detail", async () => {
    const threadId = "local:test:read-position";
    await seedThread(threadId, 5);
    const { app, viewer } = await authenticatedApi("reader@example.com");
    const { viewer: otherViewer } = await authenticatedApi(
      "other-reader@example.com",
    );
    const opened = await app.request(
      `http://localhost/api/threads/${encodeURIComponent(threadId)}`,
    );
    expect(opened.status).toBe(200);
    const etag = opened.headers.get(THREAD_DETAIL_VERSION_HEADER)!;

    const first = await putReadPosition(app, threadId, 2);
    expect(first.status).toBe(200);
    expect(threadReadPositionSchema.parse(await first.json())).toMatchObject({
      lastReadSeq: 2,
    });

    const older = await putReadPosition(app, threadId, 1);
    expect(threadReadPositionSchema.parse(await older.json())).toMatchObject({
      lastReadSeq: 2,
    });

    const ahead = await putReadPosition(app, threadId, 99);
    expect(threadReadPositionSchema.parse(await ahead.json())).toMatchObject({
      lastReadSeq: 4,
    });

    expect(
      threadDetailReportSchema.parse(
        await readThreadDetail(testApp(), threadId, {
          viewer,
        }),
      ).readPosition,
    ).toEqual({ lastReadSeq: 4 });
    const poll = await app.request(
      `http://localhost/api/threads/${encodeURIComponent(threadId)}`,
      { headers: { [THREAD_DETAIL_VERSION_HEADER]: etag } },
    );
    expect(poll.status).toBe(304);
    expect(
      threadDetailReportSchema.parse(
        await readThreadDetail(testApp(), threadId, {
          viewer: otherViewer,
        }),
      ).readPosition,
    ).toBeUndefined();
  });

  it("pages both ways from a read position that is older than the latest page", async () => {
    const threadId = "local:test:read-position-paging";
    await recordThread(threadId);
    await testApp().stores.events.append(
      threadId,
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
    await putReadPosition(app, threadId, 5);

    const detailResponse = await app.request(
      `http://localhost/api/threads/${encodeURIComponent(threadId)}?limit=10&unreadPage=true`,
    );
    expect(detailResponse.status).toBe(200);
    const detail = threadDetailReportSchema.parse(await detailResponse.json());
    expect(detail.events.map((event) => event.seq)).toEqual(
      Array.from({ length: 10 }, (_, index) => 20 + index),
    );
    expect(detail.unreadCursor).toBeDefined();
    expect(
      threadDetailReportSchema.parse(
        await readThreadDetail(testApp(), threadId, {
          limit: 10,
          viewer,
        }),
      ).unreadPage,
    ).toBeUndefined();

    const readPage = async (query: string) => {
      const response = await app.request(
        `http://localhost/api/threads/${encodeURIComponent(threadId)}/events?${query}&limit=10`,
      );
      expect(response.status).toBe(200);
      return threadEventPageSchema.parse(await response.json());
    };
    const unread = await readPage(
      `around=${encodeURIComponent(detail.unreadCursor!)}`,
    );
    expect(unread.events.map((event) => event.seq)).toEqual(
      Array.from({ length: 10 }, (_, index) => 1 + index),
    );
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

    await putReadPosition(app, threadId, 25);
    expect(
      threadDetailReportSchema.parse(
        await readThreadDetail(testApp(), threadId, {
          limit: 10,
          viewer,
        }),
      ).unreadCursor,
    ).toBeUndefined();
  });

  it("counts the viewer's own Messages as read", async () => {
    const threadId = "local:test:read-position-own";
    await recordThread(threadId);
    const { app, viewer } = await authenticatedApi("reader@example.com");
    const { viewer: otherViewer } = await authenticatedApi(
      "other-reader@example.com",
    );
    const identities = await testApp()
      .sql.db()
      .insert(juniorIdentities)
      .values(
        [viewer, otherViewer, viewer].map((user, index) => ({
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
      [2, identities[2]!.id],
      [3, identities[0]!.id],
      [5, identities[1]!.id],
    ]);
    await testApp().stores.events.append(
      threadId,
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

    const reported = await putReadPosition(app, threadId, 1);
    expect(threadReadPositionSchema.parse(await reported.json())).toMatchObject(
      { lastReadSeq: 3 },
    );
    expect(
      threadDetailReportSchema.parse(
        await readThreadDetail(testApp(), threadId, {
          viewer,
        }),
      ).readPosition,
    ).toEqual({ lastReadSeq: 3 });
    expect(
      threadDetailReportSchema.parse(
        await readThreadDetail(testApp(), threadId, {
          viewer: otherViewer,
        }),
      ).readPosition,
    ).toBeUndefined();
  });

  it("requires a viewer who may read the conversation", async () => {
    const threadId = "local:test:read-position-missing";
    await seedThread(threadId, 1);

    const unauthenticated = await createJuniorApi({
      app: testApp(),
    }).request(
      `http://localhost/api/threads/${encodeURIComponent(threadId)}/read-position`,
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

    const privateThreadId = "local:test:read-position-private";
    await seedThread(privateThreadId, 1, "private");
    const denied = await putReadPosition(app, privateThreadId, 0);
    expect(denied.status).toBe(404);
    expect(await denied.json()).toEqual(await missing.json());
    expect(
      await testApp()
        .sql.db()
        .select()
        .from(juniorThreadReadPositions)
        .where(eq(juniorThreadReadPositions.userId, viewer.id)),
    ).toEqual([]);
  });
});
