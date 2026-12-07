import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { conversationFeedSchema } from "@/api/schema";
import {
  CONVERSATION_FEED_THREAD_LIMIT,
  CONVERSATION_FEED_WAITING_LIMIT,
} from "@/conversations/schema/feed";
import { ACTIVITY_PREVIEW_MAX_LENGTH } from "@/api/schema/activity-preview-text";
import { setConversationStatus } from "@/conversations/sql/stored-status";
import { createPluginAnnotations } from "@/chat/plugins/annotations";
import { juniorConversations } from "@/db/schema";
import { storeConversationMetadataFixture } from "../../../fixtures/conversation-metadata";
import {
  ACTION_ITEM,
  addItem,
  createStatusFixture,
  lastSeq,
  recordSlackRoot,
} from "../../../fixtures/conversation-status";
import { expectResponseBudget } from "../../../fixtures/response-budget";
import { seedDashboardScale } from "../../../fixtures/dashboard-scale";
import { expectSqlBudget } from "../../../fixtures/sql-budget";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

type StatusFixture = Awaited<ReturnType<typeof createStatusFixture>>;

// The longest message that the web composer accepts. An assistant message
// has no cap, and the feed row previews only its start.
const LATEST_MESSAGE_CHARS = 32_000;

function text(length: number, fill = "x"): string {
  return fill.repeat(length);
}

function url(length: number): string {
  const base = "https://github.com/getsentry/junior/pull/1?q=";
  return base + text(length - base.length);
}

/**
 * Give a root the most that a feed row can show: a full title, Threads, a
 * long latest message, a summary, an open Inbox item, and annotations at their max
 * lengths.
 */
async function makeHeavy(fixture: StatusFixture, conversationId: string) {
  await testApp()
    .sql.db()
    .update(juniorConversations)
    .set({ title: text(200, "t") })
    .where(eq(juniorConversations.conversationId, conversationId));
  for (let index = 0; index < 3; index += 1) {
    await fixture.conversationStore.createChild({
      childConversationId: `agent:${conversationId}:thread-${index}`,
      kind: "thread",
      parentConversationId: conversationId,
      title: text(200, "h"),
    });
  }
  await testApp().stores.events.append(conversationId, [
    {
      data: {
        type: "message",
        messageId: `${conversationId}:long`,
        role: "assistant",
        text: text(LATEST_MESSAGE_CHARS, "m"),
      },
      createdAtMs: Date.now(),
    },
  ]);
  await storeConversationMetadataFixture(testApp().sql.db(), {
    conversationId,
    summary: text(600, "s"),
    throughSeq: await lastSeq(testApp(), conversationId),
  });
  await addItem(testApp(), conversationId, ACTION_ITEM);
  const annotations = createPluginAnnotations({
    conversationId,
    db: testApp().sql.db(),
    plugin: "github",
  });
  await annotations.upsert({
    kind: "object",
    key: text(256, "k"),
    objectType: "code_change",
    title: text(512, "t"),
    url: url(2048),
  });
  await annotations.upsert({
    kind: "resource_link",
    key: text(256, "j"),
    url: url(2048),
  });
}

describe("conversation list API response budget", () => {
  it("keeps each row of a heavy viewer's feed inside a size budget", async () => {
    const fixture = await createStatusFixture(testApp());
    await seedDashboardScale(testApp());
    // Rows older than the page whose roll-up asks for a person join the
    // first page after it.
    const waitingIds: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const conversationId = await recordSlackRoot(
        fixture.conversationStore,
        `1700000000.1000${index}`,
      );
      await makeHeavy(fixture, conversationId);
      waitingIds.push(conversationId);
    }
    const db = testApp().sql.db();
    await setConversationStatus(db, [waitingIds[0]!], {
      status: "needs_input",
    });
    await setConversationStatus(db, waitingIds.slice(1), { status: "failed" });
    // A waiting row idle for over a week stays on its activity page.
    const staleId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.09999",
    );
    await setConversationStatus(db, [staleId], { status: "needs_input" });
    await db
      .update(juniorConversations)
      .set({ lastActivityAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) })
      .where(eq(juniorConversations.conversationId, staleId));
    for (let index = 0; index < 50; index += 1) {
      await recordSlackRoot(
        fixture.conversationStore,
        `1700000000.2${String(index).padStart(4, "0")}`,
      );
    }
    const pinnedIds: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const conversationId = await recordSlackRoot(
        fixture.conversationStore,
        `1700000000.3000${index}`,
      );
      await makeHeavy(fixture, conversationId);
      const pin = await fixture.request(
        `/api/conversations/${encodeURIComponent(conversationId)}/participants/me`,
        {
          body: JSON.stringify({ pinned: true }),
          headers: { "content-type": "application/json" },
          method: "PATCH",
        },
      );
      expect(pin.status).toBe(200);
      pinnedIds.push(conversationId);
    }

    const response = await expectResponseBudget(
      () =>
        expectSqlBudget(
          () => fixture.request("/api/conversations?include=links,media"),
          // Threads' tree states wait for the Thread read: one more round.
          { statements: 18, serialRounds: 4 },
        ),
      // Pins are not paged, so the body has no budget.
      {
        // A row's own fields, plus its activity preview, which holds the
        // start of the latest message.
        conversations: 1_959 + 469,
        // A row lists many of these. Each item has its own budget, and the
        // row leaves them out.
        "conversations.participants": 52,
        "conversations.sidebarAnnotations": 674,
        // A Thread's own fields, plus its tree state and Watch flag.
        "conversations.threads": 673,
      },
    );
    expect(response.status).toBe(200);
    const feed = conversationFeedSchema.parse(await response.json());
    expect(feed.conversations.map((row) => row.conversationId)).toEqual(
      expect.arrayContaining([...pinnedIds, ...waitingIds]),
    );
    expect(feed.conversations.map((row) => row.conversationId)).not.toContain(
      staleId,
    );
    expect(feed.nextCursor).toBeDefined();
    expect(feed.conversations[0]?.activityPreview?.text).toHaveLength(
      ACTIVITY_PREVIEW_MAX_LENGTH,
    );
  });

  it("caps a row's Threads and the waiting rows from outside the page", async () => {
    const fixture = await createStatusFixture(testApp());
    const waitingIds: string[] = [];
    for (let index = 0; index <= CONVERSATION_FEED_WAITING_LIMIT; index += 1) {
      const conversationId = await recordSlackRoot(
        fixture.conversationStore,
        `1700000000.1${String(index).padStart(4, "0")}`,
      );
      waitingIds.push(conversationId);
    }
    // The newest waits through its Thread's status, as its roll-up shows.
    const threadRootId = waitingIds.at(-1)!;
    const waitingThreadId = `agent:${threadRootId}:thread`;
    await fixture.conversationStore.createChild({
      childConversationId: waitingThreadId,
      kind: "thread",
      parentConversationId: threadRootId,
    });
    await setConversationStatus(
      testApp().sql.db(),
      [waitingThreadId, ...waitingIds.slice(0, -1)],
      { status: "needs_input" },
    );
    // An open Inbox item alone does not pull an older row into the page.
    const askedId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.09999",
    );
    await addItem(testApp(), askedId, ACTION_ITEM);
    for (let index = 0; index < 50; index += 1) {
      await recordSlackRoot(
        fixture.conversationStore,
        `1700000000.2${String(index).padStart(4, "0")}`,
      );
    }
    const rootId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.30000",
    );
    // One nested Thread, so the cap keeps whole chains.
    for (let index = 0; index < CONVERSATION_FEED_THREAD_LIMIT; index += 1) {
      await fixture.conversationStore.createChild({
        childConversationId: `agent:${rootId}:thread-${index}`,
        kind: "thread",
        parentConversationId: rootId,
      });
    }
    await fixture.conversationStore.createChild({
      childConversationId: `agent:${rootId}:nested`,
      kind: "thread",
      parentConversationId: `agent:${rootId}:thread-0`,
    });

    const response = await fixture.request("/api/conversations");
    expect(response.status).toBe(200);
    const feed = conversationFeedSchema.parse(await response.json());
    const root = feed.conversations.find(
      (row) => row.conversationId === rootId,
    );
    const shown = (root?.threads ?? []).flatMap((thread) => [
      thread.conversationId,
      ...(thread.threads ?? []).map((nested) => nested.conversationId),
    ]);
    expect(shown).toHaveLength(CONVERSATION_FEED_THREAD_LIMIT);
    expect(root?.omittedThreadCount).toBe(1);
    // The newest waiting rows join the page. The oldest come on a later one.
    const ids = new Set(feed.conversations.map((row) => row.conversationId));
    expect(waitingIds.filter((id) => ids.has(id))).toEqual(waitingIds.slice(1));
    expect(ids.has(askedId)).toBe(false);
    expect(feed.waitingRowsTruncated).toBe(true);
  });
});
