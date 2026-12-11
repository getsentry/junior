import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { purgeConversation } from "@/conversations/retention";
import { migrateSchema } from "@/conversations/sql/migrations";
import {
  purgeConversationTree,
  selectExpiredRoots,
} from "@/conversations/sql/purge";
import { juniorConversationEvents, juniorConversations } from "@/db/schema";
import {
  BASE_MS,
  DAY_MS,
  seedConversation,
  seedDestination,
} from "../../fixtures/conversation-retention";
import {
  createJuniorSqlFixture,
  type LocalJuniorSqlFixture,
  useDatabase,
} from "../../fixtures/sql";
import { useAppContext } from "../../fixtures/app-context";

useDatabase();

const testApp = useAppContext();

// A Quick question is its own root, but it reads its source's history in
// place, so retention keeps the source until the Quick question is purged.
describe("retention purge of a fork's source", () => {
  let fixture: LocalJuniorSqlFixture;
  const purgeApp = () => ({ ...testApp(), sql: fixture.sql });
  const eventCount = async (conversationId: string) =>
    (
      await fixture.sql
        .db()
        .select()
        .from(juniorConversationEvents)
        .where(eq(juniorConversationEvents.conversationId, conversationId))
    ).length;

  beforeEach(async () => {
    fixture = await createJuniorSqlFixture();
    await migrateSchema(fixture.sql);
  });

  afterEach(async () => {
    await fixture.close();
  });

  it("keeps a source while a Quick question reads its history, and purges it after", async () => {
    const destinationId = await seedDestination(fixture.sql, "public");
    const nowMs = BASE_MS + 100 * DAY_MS;
    const retention = {
      publicWindowMs: 90 * DAY_MS,
      privateWindowMs: 14 * DAY_MS,
    };
    await seedConversation(fixture.sql, {
      conversationId: "old-source",
      destinationId,
      lastActivityAtMs: BASE_MS,
    });
    await seedConversation(fixture.sql, {
      conversationId: "old-child",
      parentConversationId: "old-source",
      lastActivityAtMs: BASE_MS,
    });
    // The Quick question forks the source's child agent.
    await seedConversation(fixture.sql, {
      conversationId: "quick-question",
      destinationId,
      lastActivityAtMs: nowMs - DAY_MS,
      withContent: false,
    });
    await fixture.sql
      .db()
      .update(juniorConversations)
      .set({ forkedFromConversationId: "old-child" })
      .where(eq(juniorConversations.conversationId, "quick-question"));
    await fixture.sql
      .db()
      .insert(juniorConversationEvents)
      .values({
        conversationId: "quick-question",
        seq: 0,
        historyVersion: 0,
        schemaVersion: 1,
        type: "history_base",
        payload: {
          sourceConversationId: "old-child",
          historyVersion: 0,
          throughSeq: 0,
        },
        createdAt: new Date(nowMs - DAY_MS),
      });
    const select = () =>
      selectExpiredRoots(fixture.sql, { nowMs, ...retention, limit: 10 });

    await expect(select()).resolves.toEqual([]);
    await expect(
      purgeConversationTree(purgeApp(), {
        rootConversationId: "old-source",
        nowMs,
        retention,
      }),
    ).resolves.toEqual({ purged: false, conversations: 0 });
    expect(await eventCount("old-child")).toBe(1);

    await purgeConversation(purgeApp(), "quick-question", { nowMs });
    await expect(select()).resolves.toEqual([
      { conversationId: "old-source", visibility: "public" },
    ]);
    await expect(
      purgeConversationTree(purgeApp(), {
        rootConversationId: "old-source",
        nowMs,
        retention,
      }),
    ).resolves.toEqual({ purged: true, conversations: 2 });
  });
});
