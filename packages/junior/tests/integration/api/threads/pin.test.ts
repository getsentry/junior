import { THREAD_DETAIL_VERSION_HEADER } from "@/api/schema";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import { readThreadDetail } from "@/threads/detail";
import { readThreadFeed, readThreadFeedFromSql } from "@/threads/list";
import type { JuniorApiEnv } from "@/api/route";
import {
  threadDetailReportSchema,
  pinThreadResponseSchema,
  reorderPinnedThreadsResponseSchema,
} from "@/api/schema";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { juniorThreadParticipants, juniorThreads } from "@/db/schema";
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

async function storeThread(args: {
  conversationId: string;
  nowMs: number;
  visibility: "private" | "public";
}) {
  await testApp().stores.conversations.recordActivity({
    conversationId: args.conversationId,
    destination: { platform: "local", conversationId: args.conversationId },
    nowMs: args.nowMs,
    source: "internal",
    title: args.conversationId,
    visibility: args.visibility,
  });
}

async function addParticipant(conversationId: string, userId: string) {
  await testApp()
    .sql.db()
    .insert(juniorThreadParticipants)
    .values({
      lastMessageAt: new Date(1_000),
      rootConversationId: conversationId,
      userId,
    });
}

function setPin(
  app: Hono<JuniorApiEnv>,
  conversationId: string,
  pinned: boolean,
) {
  return app.request(
    `http://localhost/api/conversations/${conversationId}/pin`,
    {
      body: JSON.stringify({ pinned }),
      headers: { "content-type": "application/json" },
      method: "PATCH",
    },
  );
}

function setPinOrder(app: Hono<JuniorApiEnv>, conversationIds: string[]) {
  return app.request("http://localhost/api/conversations/pin-order", {
    body: JSON.stringify({ conversationIds }),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
}

async function pinPositions(
  viewer: Awaited<ReturnType<typeof authenticatedApi>>["viewer"],
) {
  const feed = await readThreadFeed(testApp(), { viewer });
  return Object.fromEntries(
    feed.conversations.map((conversation) => [
      conversation.conversationId,
      conversation.pinPosition,
    ]),
  );
}

async function feedIds(viewer: Parameters<typeof readThreadFeed>[1]) {
  const feed = await readThreadFeed(testApp(), viewer);
  return feed.conversations.map((conversation) => ({
    conversationId: conversation.conversationId,
    pinned: Boolean(conversation.pinnedAt),
  }));
}

describe("conversation pin API", () => {
  it("sorts the viewer's pins first, keeps pins on archive, and restores on pin", async () => {
    const older = "local:test:pin-older";
    const newer = "local:test:pin-newer";
    await storeThread({
      conversationId: older,
      nowMs: 1_000,
      visibility: "private",
    });
    await storeThread({
      conversationId: newer,
      nowMs: 2_000,
      visibility: "private",
    });
    const { app, viewer } = await authenticatedApi("pinner@example.com");
    const other = await authenticatedApi("other@example.com");
    for (const id of [older, newer]) {
      await addParticipant(id, viewer.id);
      await addParticipant(id, other.viewer.id);
    }

    const detailPath = `http://localhost/api/conversations/${older}`;
    const unpinnedEtag = (await app.request(detailPath)).headers.get(
      THREAD_DETAIL_VERSION_HEADER,
    )!;

    const pin = await setPin(app, older, true);
    expect(pin.status).toBe(200);
    expect(pinThreadResponseSchema.parse(await pin.json())).toEqual({
      pinnedAt: expect.any(String),
    });
    // The older pinned root sorts before newer activity, so it stays inside
    // the feed limit.
    await expect(feedIds({ viewer })).resolves.toEqual([
      { conversationId: older, pinned: true },
      { conversationId: newer, pinned: false },
    ]);
    await expect(feedIds({ viewer: other.viewer })).resolves.toEqual([
      { conversationId: newer, pinned: false },
      { conversationId: older, pinned: false },
    ]);
    // A child uses its root's pin, so the API refuses a child pin or unpin
    // and names the root.
    const child = "agent:pin-child";
    await testApp().stores.conversations.createChild({
      childConversationId: child,
      kind: "task",
      parentConversationId: newer,
    });
    for (const pinned of [true, false]) {
      const childPin = await setPin(app, child, pinned);
      expect(childPin.status).toBe(409);
      await expect(childPin.json()).resolves.toEqual({
        error: `A child conversation cannot be pinned or unpinned. It uses its root's pin: ${newer}.`,
      });
    }
    await expect(feedIds({ viewer })).resolves.toEqual([
      { conversationId: older, pinned: true },
      { conversationId: newer, pinned: false },
    ]);
    // A pin is viewer state, so an open detail page revalidates.
    const pinnedDetail = await app.request(detailPath, {
      headers: { [THREAD_DETAIL_VERSION_HEADER]: unpinnedEtag },
    });
    expect(pinnedDetail.status).toBe(200);
    expect(
      threadDetailReportSchema.parse(await pinnedDetail.json()).pinnedAt,
    ).toEqual(expect.any(String));

    const archive = await app.request(
      "http://localhost/api/conversations/archive",
      {
        body: JSON.stringify({
          archived: true,
          conversations: [
            {
              conversationId: older,
              lastSeenAt: new Date(1_000).toISOString(),
            },
          ],
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    expect(archive.status).toBe(200);
    // Archive applies to everyone but leaves each person's pin alone.
    expect(
      threadDetailReportSchema.parse(
        await readThreadDetail(testApp(), older, { viewer }),
      ).pinnedAt,
    ).toEqual(expect.any(String));
    await expect(feedIds({ viewer: other.viewer })).resolves.toEqual([
      { conversationId: newer, pinned: false },
    ]);
    // A pin restores the archive for everyone.
    expect((await setPin(other.app, older, true)).status).toBe(200);
    await expect(feedIds({ viewer })).resolves.toEqual([
      { conversationId: older, pinned: true },
      { conversationId: newer, pinned: false },
    ]);
    // Pins do not use up a page and do not repeat on later pages.
    const newest = "local:test:pin-newest";
    await storeThread({
      conversationId: newest,
      nowMs: 3_000,
      visibility: "private",
    });
    await addParticipant(newest, viewer.id);
    // More pins than one page, idle for longer than every unpinned row:
    // the first page still has them all.
    const idlePins = ["local:test:pin-idle-a", "local:test:pin-idle-b"];
    for (const [index, conversationId] of idlePins.entries()) {
      await storeThread({
        conversationId,
        nowMs: 100 + index,
        visibility: "private",
      });
      await addParticipant(conversationId, viewer.id);
      expect((await setPin(app, conversationId, true)).status).toBe(200);
    }
    const firstPage = await readThreadFeedFromSql(testApp(), {
      limit: 1,
      viewer,
    });
    const firstIds = firstPage.conversations.map((row) => row.conversationId);
    expect(firstIds).toHaveLength(4);
    expect(firstIds).toEqual(
      expect.arrayContaining([older, ...idlePins, newest]),
    );
    const secondPage = await readThreadFeedFromSql(testApp(), {
      cursor: firstPage.nextCursor,
      limit: 1,
      viewer,
    });
    expect(secondPage.conversations.map((row) => row.conversationId)).toEqual([
      newer,
    ]);
    expect(secondPage.nextCursor).toBeUndefined();
    // An Automation run has no parent, so it takes its own pin like a root.
    await testApp()
      .sql.db()
      .update(juniorThreads)
      .set({ kind: "automation" })
      .where(eq(juniorThreads.conversationId, newer));
    expect((await setPin(app, newer, true)).status).toBe(200);
    expect(
      threadDetailReportSchema.parse(
        await readThreadDetail(testApp(), newer, { viewer }),
      ),
    ).toMatchObject({ kind: "automation", pinnedAt: expect.any(String) });
    // So does a lead.
    await testApp()
      .sql.db()
      .update(juniorThreads)
      .set({ kind: "lead" })
      .where(eq(juniorThreads.conversationId, older));
    expect((await setPin(app, older, false)).status).toBe(200);
    expect(
      threadDetailReportSchema.parse(
        await readThreadDetail(testApp(), older, { viewer }),
      ),
    ).toMatchObject({ kind: "lead", pinnedAt: null });
  });

  it("keeps the viewer's Pinned order until a pin changes", async () => {
    const [first, second, third, unpinned] = [
      "local:test:pin-order-first",
      "local:test:pin-order-second",
      "local:test:pin-order-third",
      "local:test:pin-order-unpinned",
    ];
    const { app, viewer } = await authenticatedApi("orderer@example.com");
    const other = await authenticatedApi("order-other@example.com");
    for (const [index, id] of [first, second, third, unpinned].entries()) {
      await storeThread({
        conversationId: id,
        nowMs: 1_000 + index,
        visibility: "private",
      });
      await addParticipant(id, viewer.id);
      await addParticipant(id, other.viewer.id);
    }
    for (const id of [first, second, third]) {
      expect((await setPin(app, id, true)).status).toBe(200);
    }
    expect((await setPin(other.app, first, true)).status).toBe(200);

    // An unpinned id gets no place.
    const reorder = await setPinOrder(app, [third, first, unpinned, second]);
    expect(reorder.status).toBe(200);
    expect(
      reorderPinnedThreadsResponseSchema.parse(await reorder.json()),
    ).toEqual({ conversationIds: [third, first, second] });
    await expect(pinPositions(viewer)).resolves.toEqual({
      [first]: 1,
      [second]: 3,
      [third]: 0,
      [unpinned]: undefined,
    });
    // The order belongs to the viewer.
    await expect(pinPositions(other.viewer)).resolves.toEqual({
      [first]: undefined,
      [second]: undefined,
      [third]: undefined,
      [unpinned]: undefined,
    });

    // A placed pin that the list leaves out moves after the listed pins.
    expect((await setPinOrder(app, [second, third])).status).toBe(200);
    await expect(pinPositions(viewer)).resolves.toMatchObject({
      [first]: 3,
      [second]: 0,
      [third]: 1,
    });

    // A pin made again has no place, so it sorts first.
    await setPin(app, first, false);
    await setPin(app, first, true);
    expect((await pinPositions(viewer))[first]).toBeUndefined();

    expect((await setPinOrder(app, [second, second])).status).toBe(400);
  });

  it("lets only participants pin, so a pin grants no access", async () => {
    const shared = "local:test:pin-public";
    const hidden = "local:test:pin-private";
    await storeThread({
      conversationId: shared,
      nowMs: 1_000,
      visibility: "public",
    });
    await storeThread({
      conversationId: hidden,
      nowMs: 1_000,
      visibility: "private",
    });
    // A child of a hidden conversation must not reveal it, so access comes
    // before the child refusal, which names the root.
    const hiddenChild = "agent:pin-private-child";
    await testApp().stores.conversations.createChild({
      childConversationId: hiddenChild,
      kind: "task",
      parentConversationId: hidden,
    });
    const { app, viewer } = await authenticatedApi("reader@example.com");

    // A reader of a public conversation is not a participant. A pin would add
    // a participant row, which grants send and control access.
    expect((await setPin(app, shared, true)).status).toBe(404);
    expect((await setPin(app, hidden, true)).status).toBe(404);
    expect((await setPin(app, hiddenChild, true)).status).toBe(404);
    await expect(feedIds({ viewer })).resolves.toEqual([]);
    expect(
      threadDetailReportSchema.parse(
        await readThreadDetail(testApp(), shared, { viewer }),
      ).isParticipant,
    ).toBe(false);
  });
});
