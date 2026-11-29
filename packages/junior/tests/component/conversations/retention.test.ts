import { getAppContext } from "@/app/context";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  purgeConversation,
  runRetentionPurge,
} from "@/chat/conversations/retention";
import { storeConversationEmbedding } from "@/chat/conversations/embedding";
import { migrateSchema } from "@/chat/conversations/sql/migrations";
import {
  purgeConversationTree,
  selectExpiredRoots,
} from "@/chat/conversations/sql/purge";
import {
  juniorConversationEvents,
  juniorConversationEmbeddings,
  juniorConversations,
  juniorAgentBindings,
  juniorAutomationRuns,
  juniorAutomations,
  juniorIdentities,
  juniorInboxSnoozes,
  juniorInboxItemConversations,
  juniorInboxItems,
  juniorQuestions,
  juniorUsers,
  juniorTurnInbox,
  juniorTurnOutbox,
  juniorTurns,
} from "@/db/schema";
import type { JuniorSqlDatabase, JuniorSqlExecutor } from "@/db/db";
import { storeConversationMetadataFixture } from "../../fixtures/conversation-metadata";
import {
  BASE_MS,
  DAY_MS,
  seedConversation,
  seedDestination,
} from "../../fixtures/conversation-retention";
import {
  dismissOpenInboxItems,
  getInboxItem,
  insertInboxItem,
} from "@/chat/inbox-items/store";
import {
  snoozeInboxItems,
  snoozeTimerTrigger,
  unsnoozeInboxRow,
} from "@/chat/inbox-snoozes/store";
import {
  createJuniorSqlFixture,
  type LocalJuniorSqlFixture,
  useDatabase,
} from "../../fixtures/sql";
import { useAppContext } from "../../fixtures/app-context";

useDatabase();

useAppContext();

async function eventCount(
  executor: JuniorSqlDatabase,
  conversationId: string,
): Promise<number> {
  const rows = await executor
    .db()
    .select()
    .from(juniorConversationEvents)
    .where(eq(juniorConversationEvents.conversationId, conversationId));
  return rows.length;
}

async function readConversation(
  executor: JuniorSqlDatabase,
  conversationId: string,
): Promise<typeof juniorConversations.$inferSelect> {
  const rows = await executor
    .db()
    .select()
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, conversationId));
  return rows[0]!;
}

/** Set the visibility of the roots at a Destination, for test setup. */
async function setVisibility(
  executor: JuniorSqlDatabase,
  destinationId: string,
  visibility: "public" | "private",
): Promise<void> {
  await executor
    .db()
    .update(juniorConversations)
    .set({ visibility })
    .where(
      and(
        eq(juniorConversations.destinationId, destinationId),
        isNull(juniorConversations.parentConversationId),
      ),
    );
}

/** Add a Turn that took one input, as the Turn engine writes them. */
async function seedTurn(
  executor: JuniorSqlDatabase,
  conversationId: string,
): Promise<string> {
  await executor
    .db()
    .insert(juniorIdentities)
    .values({
      createdAt: new Date(BASE_MS),
      id: "identity:turn-actor",
      kind: "user",
      provider: "slack",
      providerSubjectId: "U-turn",
      providerTenantId: "T1",
      updatedAt: new Date(BASE_MS),
    })
    .onConflictDoNothing();
  const turnId = randomUUID();
  await executor.db().insert(juniorTurns).values({
    id: turnId,
    conversationId,
    state: "queued",
    priority: 0,
  });
  await executor
    .db()
    .insert(juniorTurnInbox)
    .values({
      id: randomUUID(),
      conversationId,
      actorIdentityId: "identity:turn-actor",
      groupKey: "group:turn-actor",
      source: {
        kind: "slack",
        teamId: "T123",
        channelId: "C123",
        visibility: "public",
      },
      destination: null,
      payload: { text: "private input" },
      idempotencyKey: `slack-event:${conversationId}`,
      turnId,
      delivery: "defer",
      sentAt: new Date(BASE_MS),
    });
  return turnId;
}

describe("retention purge job", () => {
  let fixture: LocalJuniorSqlFixture;

  beforeEach(async () => {
    fixture = await createJuniorSqlFixture();
    await migrateSchema(fixture.sql);
  });

  afterEach(async () => {
    await fixture.close();
  });

  it("keeps public at 15 days, purges public at 91 days, and private at 15 days", async () => {
    const publicDest = await seedDestination(fixture.sql, "public");
    const privateDest = await seedDestination(fixture.sql, "private");
    await seedConversation(fixture.sql, {
      conversationId: "pub",
      destinationId: publicDest,
      lastActivityAtMs: BASE_MS,
    });
    await seedConversation(fixture.sql, {
      conversationId: "priv",
      destinationId: privateDest,
      lastActivityAtMs: BASE_MS,
    });
    const addItem = async (conversationId: string, automationId?: string) =>
      (await insertInboxItem(fixture.sql.db(), {
        subject: {
          id: `rollout:${conversationId}:${automationId ?? "chat"}`,
          kind: "question",
        },
        owner: { id: conversationId, kind: "conversation" },
        assignedToEveryone: false,
        assigneeUserIds: [],
        body: "The rollout waits on an answer.",
        conversationIds: [conversationId],
        kind: "action",
        nowMs: BASE_MS,
        request: {
          question: "Continue the rollout?",
          fields: [{ id: "note", kind: "text", label: "Note" }],
        },
        title: "Continue the rollout?",
      }))!.id;
    const pubItem = await addItem("pub");
    // A live Automation keeps its item up to date in later runs, but the item
    // still names the Conversation of the first run. That run's row names the
    // Automation.
    for (const [conversationId, destinationId] of [
      ["pub-run", publicDest],
      ["priv-run", privateDest],
    ] as const) {
      await seedConversation(fixture.sql, {
        conversationId,
        destinationId,
        lastActivityAtMs: BASE_MS,
      });
    }
    await fixture.sql
      .db()
      .insert(juniorIdentities)
      .values({
        createdAt: new Date(BASE_MS),
        id: "identity:creator",
        kind: "user",
        provider: "slack",
        providerSubjectId: "U1",
        providerTenantId: "T1",
        updatedAt: new Date(BASE_MS),
      });
    await fixture.sql
      .db()
      .insert(juniorAutomations)
      .values({
        channelId: "C1",
        createdAtMs: BASE_MS,
        creatorIdentityId: "identity:creator",
        creatorSlackUserId: "U1",
        id: "auto-rollout",
        instruction: "Check the rollout.",
        kind: "scheduled",
        record: {} as any,
        status: "active",
        teamId: "T1",
      });
    await fixture.sql
      .db()
      .insert(juniorAutomationRuns)
      .values(
        ["pub-run", "priv-run"].map((conversationId) => ({
          automationId: "auto-rollout",
          completedAtMs: BASE_MS,
          conversationId,
          id: `run-${conversationId}`,
          status: "completed" as const,
        })),
      );
    const automationItem = await addItem("pub-run", "auto-rollout");
    const privateAutomationItem = await addItem("priv-run", "auto-rollout");

    // At 15 days: private is expired (14d window), public is retained (90d).
    const first = await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      {
        nowMs: BASE_MS + 15 * DAY_MS,
      },
    );
    expect(first.purged).toBe(2);
    expect(await eventCount(fixture.sql, "priv")).toBe(0);
    expect(await eventCount(fixture.sql, "pub")).toBe(1);
    expect(
      (await readConversation(fixture.sql, "pub")).transcriptPurgedAt,
    ).toBe(null);
    expect((await getInboxItem(fixture.sql.db(), pubItem))?.status).toBe(
      "open",
    );
    // A purge deletes a private item, but not an open item of an
    // Automation, because a later run can still change it.
    expect(
      (await getInboxItem(fixture.sql.db(), privateAutomationItem))?.status,
    ).toBe("open");

    // A purge that rolls back keeps the item and its question open: the
    // dismiss and the question's close commit with the purge.
    const pubQuestionClosedAt = async () =>
      (
        await fixture.sql
          .db()
          .select({ closedAt: juniorQuestions.closedAt })
          .from(juniorQuestions)
          .where(eq(juniorQuestions.id, "rollout:pub:chat"))
      )[0]?.closedAt;
    await expect(
      fixture.sql.transaction(async () => {
        await purgeConversationTree(
          { ...getAppContext(), sql: fixture.sql },
          {
            rootConversationId: "pub",
            nowMs: BASE_MS + 91 * DAY_MS,
            retention: {
              publicWindowMs: 90 * DAY_MS,
              privateWindowMs: 14 * DAY_MS,
            },
          },
        );
        expect(await pubQuestionClosedAt()).toBeInstanceOf(Date);
        throw new Error("roll back the purge");
      }),
    ).rejects.toThrow("roll back the purge");
    expect((await getInboxItem(fixture.sql.db(), pubItem))?.status).toBe(
      "open",
    );
    expect(await pubQuestionClosedAt()).toBeNull();

    // At 91 days: the public conversation crosses its 90-day window. No
    // agent can act on its open item after the purge, so the item closes.
    const second = await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      {
        nowMs: BASE_MS + 91 * DAY_MS,
      },
    );
    expect(second.purged).toBe(2);
    expect(await eventCount(fixture.sql, "pub")).toBe(0);
    expect(await getInboxItem(fixture.sql.db(), pubItem)).toMatchObject({
      closeReason: "Conversation purged",
      status: "dismissed",
    });
    // A later run of the Automation can still change its item.
    expect((await getInboxItem(fixture.sql.db(), automationItem))?.status).toBe(
      "open",
    );

    // An older purge left an item open. The next run removes it, because
    // the item is as private as its Conversation. Then the tree has no more
    // work, because the Automation item is not work.
    const privItem = await addItem("priv");
    const third = await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      {
        nowMs: BASE_MS + 91 * DAY_MS,
      },
    );
    expect(third.purged).toBe(1);
    expect(await getInboxItem(fixture.sql.db(), privItem)).toBeUndefined();
    const fourth = await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      {
        nowMs: BASE_MS + 91 * DAY_MS,
      },
    );
    expect(fourth.purged).toBe(0);

    // After the Automation item closes, the next purge deletes it.
    await dismissOpenInboxItems(fixture.sql.db(), {
      automationId: "auto-rollout",
      nowMs: BASE_MS + 91 * DAY_MS,
      reason: "Automation deleted",
    });
    const fifth = await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      {
        nowMs: BASE_MS + 91 * DAY_MS,
      },
    );
    expect(fifth.purged).toBe(1);
    expect(
      await getInboxItem(fixture.sql.db(), privateAutomationItem),
    ).toBeUndefined();
  });

  it("deletes snoozes 30 days after they were made, once they end", async () => {
    const dest = await seedDestination(fixture.sql, "public");
    await seedConversation(fixture.sql, {
      conversationId: "snoozed",
      destinationId: dest,
      lastActivityAtMs: BASE_MS + 40 * DAY_MS,
    });
    await fixture.sql
      .db()
      .insert(juniorUsers)
      .values({
        createdAt: new Date(BASE_MS),
        id: "user:snoozer",
        primaryEmail: "snoozer@example.com",
        primaryEmailNormalized: "snoozer@example.com",
        updatedAt: new Date(BASE_MS),
      });
    const item = await insertInboxItem(fixture.sql.db(), {
      subject: { id: "rollout:snoozed", kind: "question" },
      owner: { id: "snoozed", kind: "conversation" },
      assignedToEveryone: false,
      assigneeUserIds: [],
      body: "The rollout waits on an answer.",
      conversationIds: ["snoozed"],
      kind: "notice",
      nowMs: BASE_MS,
      title: "Rollout paused",
    });
    const snooze = async (nowMs: number) => {
      const [id] = await snoozeInboxItems(fixture.sql.db(), {
        items: [
          {
            inboxItemId: item!.id,
            triggers: [snoozeTimerTrigger(`inbox-snooze:${nowMs}`)],
          },
        ],
        nowMs,
        userId: "user:snoozer",
      });
      return id!;
    };
    const wake = () =>
      unsnoozeInboxRow(fixture.sql.db(), {
        rootConversationId: "snoozed",
        userId: "user:snoozer",
      });
    await snooze(BASE_MS);
    await wake();
    const recent = await snooze(BASE_MS + 20 * DAY_MS);
    await wake();
    const oldSnoozed = await snooze(BASE_MS);

    await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      { nowMs: BASE_MS + 31 * DAY_MS },
    );
    const left = await fixture.sql
      .db()
      .select({ id: juniorInboxSnoozes.id })
      .from(juniorInboxSnoozes);
    // A snoozed item stays snoozed until it wakes.
    expect(left.map((row) => row.id).sort()).toEqual(
      [oldSnoozed, recent].sort(),
    );
  });

  it("shortens the window when visibility flips public to private", async () => {
    const dest = await seedDestination(fixture.sql, "public");
    await seedConversation(fixture.sql, {
      conversationId: "flip",
      destinationId: dest,
      lastActivityAtMs: BASE_MS,
    });

    // Still public at 15 days: retained.
    await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      { nowMs: BASE_MS + 15 * DAY_MS },
    );
    expect(await eventCount(fixture.sql, "flip")).toBe(1);

    // Flip to private, then the next pass at 15 days applies the 14-day window.
    await setVisibility(fixture.sql, dest, "private");
    const result = await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      {
        nowMs: BASE_MS + 15 * DAY_MS,
      },
    );
    expect(result.purged).toBe(1);
    expect(await eventCount(fixture.sql, "flip")).toBe(0);
  });

  it("rechecks activity and visibility inside the destructive transaction", async () => {
    const dest = await seedDestination(fixture.sql, "public");
    await seedConversation(fixture.sql, {
      conversationId: "raced",
      destinationId: dest,
      lastActivityAtMs: BASE_MS,
    });
    const nowMs = BASE_MS + 91 * DAY_MS;
    await expect(
      selectExpiredRoots(fixture.sql, {
        nowMs,
        publicWindowMs: 90 * DAY_MS,
        privateWindowMs: 14 * DAY_MS,
        limit: 10,
      }),
    ).resolves.toEqual([expect.objectContaining({ conversationId: "raced" })]);

    await fixture.sql
      .db()
      .update(juniorConversations)
      .set({ lastActivityAt: new Date(nowMs), updatedAt: new Date(nowMs) })
      .where(eq(juniorConversations.conversationId, "raced"));
    await setVisibility(fixture.sql, dest, "private");

    await expect(
      purgeConversationTree(
        { ...getAppContext(), sql: fixture.sql },
        {
          rootConversationId: "raced",
          nowMs,
          retention: {
            publicWindowMs: 90 * DAY_MS,
            privateWindowMs: 14 * DAY_MS,
          },
        },
      ),
    ).resolves.toEqual({ purged: false, conversations: 0 });
    expect(await eventCount(fixture.sql, "raced")).toBe(1);
  });

  it("rides descendants on the root window and purges the whole subtree", async () => {
    const dest = await seedDestination(fixture.sql, "public");
    // Fresh public root, but its advisor child has old activity and content.
    await seedConversation(fixture.sql, {
      conversationId: "root",
      destinationId: dest,
      lastActivityAtMs: BASE_MS + 100 * DAY_MS,
    });
    await seedConversation(fixture.sql, {
      conversationId: "child",
      parentConversationId: "root",
      lastActivityAtMs: BASE_MS,
    });
    await seedConversation(fixture.sql, {
      conversationId: "grandchild",
      parentConversationId: "child",
      lastActivityAtMs: BASE_MS,
    });
    const childTurnId = await seedTurn(fixture.sql, "child");
    await fixture.sql
      .db()
      .insert(juniorTurnOutbox)
      .values({
        id: randomUUID(),
        conversationId: "child",
        turnId: childTurnId,
        eventSeq: 0,
        destination: {
          platform: "slack",
          teamId: "T123",
          channelId: "C123",
        },
        state: "pending",
      });

    // The child is never a purge candidate on its own: it rides the root.
    const result = await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      {
        nowMs: BASE_MS + 30 * DAY_MS,
      },
    );
    expect(result.purged).toBe(0);
    expect(await eventCount(fixture.sql, "child")).toBe(1);
    expect(await eventCount(fixture.sql, "grandchild")).toBe(1);

    // Erasing the root purges the child's content too.
    await purgeConversation({ ...getAppContext(), sql: fixture.sql }, "root", {
      nowMs: BASE_MS + 30 * DAY_MS,
    });
    expect(await eventCount(fixture.sql, "root")).toBe(0);
    expect(await eventCount(fixture.sql, "child")).toBe(0);
    expect(await eventCount(fixture.sql, "grandchild")).toBe(0);
    await expect(
      fixture.sql.db().select().from(juniorTurnOutbox),
    ).resolves.toEqual([]);
    await expect(
      fixture.sql.db().select().from(juniorTurnInbox),
    ).resolves.toEqual([]);
    await expect(fixture.sql.db().select().from(juniorTurns)).resolves.toEqual(
      [],
    );
  });

  it("uses the freshest activity in the tree for selection and destructive recheck", async () => {
    const destinationId = await seedDestination(fixture.sql, "public");
    const nowMs = BASE_MS + 100 * DAY_MS;
    await seedConversation(fixture.sql, {
      conversationId: "old-root",
      destinationId,
      lastActivityAtMs: BASE_MS,
    });
    await seedConversation(fixture.sql, {
      conversationId: "fresh-child",
      parentConversationId: "old-root",
      lastActivityAtMs: nowMs - DAY_MS,
    });

    await expect(
      selectExpiredRoots(fixture.sql, {
        nowMs,
        publicWindowMs: 90 * DAY_MS,
        privateWindowMs: 14 * DAY_MS,
        limit: 10,
      }),
    ).resolves.toEqual([]);
    await expect(
      purgeConversationTree(
        { ...getAppContext(), sql: fixture.sql },
        {
          rootConversationId: "old-root",
          nowMs,
          retention: {
            publicWindowMs: 90 * DAY_MS,
            privateWindowMs: 14 * DAY_MS,
          },
        },
      ),
    ).resolves.toEqual({ purged: false, conversations: 0 });
    expect(await eventCount(fixture.sql, "old-root")).toBe(1);
    expect(await eventCount(fixture.sql, "fresh-child")).toBe(1);
  });

  it("keeps a tree when a child write finishes before purge locks the child", async () => {
    const destinationId = await seedDestination(fixture.sql, "public");
    const nowMs = BASE_MS + 100 * DAY_MS;
    await seedConversation(fixture.sql, {
      conversationId: "racing-root",
      destinationId,
      lastActivityAtMs: BASE_MS,
    });
    await seedConversation(fixture.sql, {
      conversationId: "racing-child",
      parentConversationId: "racing-root",
      lastActivityAtMs: BASE_MS,
    });

    let childWriteCompleted = false;
    const sql = fixture.sql;
    const racingExecutor: JuniorSqlExecutor = {
      close: sql.close.bind(sql),
      db: sql.db.bind(sql),
      execute: sql.execute.bind(sql),
      migrate: sql.migrate.bind(sql),
      query: sql.query.bind(sql),
      queryIsolated: sql.queryIsolated.bind(sql),
      transaction: sql.transaction.bind(sql),
      withMigrationLock: sql.withMigrationLock.bind(sql),
      withLock: async (name, callback) => {
        if (
          !childWriteCompleted &&
          name === "junior_conversation:racing-child"
        ) {
          await fixture.sql
            .db()
            .update(juniorConversations)
            .set({
              lastActivityAt: new Date(nowMs),
              updatedAt: new Date(nowMs),
            })
            .where(eq(juniorConversations.conversationId, "racing-child"));
          childWriteCompleted = true;
        }
        return await fixture.sql.withLock(name, callback);
      },
    };

    await expect(
      purgeConversationTree(
        { ...getAppContext(), sql: racingExecutor },
        {
          rootConversationId: "racing-root",
          nowMs,
          retention: {
            publicWindowMs: 90 * DAY_MS,
            privateWindowMs: 14 * DAY_MS,
          },
        },
      ),
    ).resolves.toEqual({ purged: false, conversations: 0 });
    expect(childWriteCompleted).toBe(true);
    expect(await eventCount(fixture.sql, "racing-root")).toBe(1);
    expect(await eventCount(fixture.sql, "racing-child")).toBe(1);
  });

  it("purges an expired root whose remaining content exists only on a child", async () => {
    const dest = await seedDestination(fixture.sql, "public");
    await seedConversation(fixture.sql, {
      conversationId: "empty-root",
      destinationId: dest,
      lastActivityAtMs: BASE_MS,
      title: null,
      channelName: null,
      withContent: false,
    });
    await fixture.sql
      .db()
      .update(juniorConversations)
      .set({ actor: null })
      .where(eq(juniorConversations.conversationId, "empty-root"));
    await seedConversation(fixture.sql, {
      conversationId: "remaining-child",
      parentConversationId: "empty-root",
      lastActivityAtMs: BASE_MS,
    });

    const result = await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      {
        nowMs: BASE_MS + 91 * DAY_MS,
      },
    );

    expect(result.purged).toBe(1);
    expect(await eventCount(fixture.sql, "remaining-child")).toBe(0);
  });

  it("selects and purges a tree whose remaining content is only a Turn input", async () => {
    const dest = await seedDestination(fixture.sql, "public");
    await seedConversation(fixture.sql, {
      conversationId: "turn-root",
      destinationId: dest,
      lastActivityAtMs: BASE_MS,
      withContent: false,
    });
    await seedTurn(fixture.sql, "turn-root");

    const result = await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      {
        nowMs: BASE_MS + 91 * DAY_MS,
      },
    );

    expect(result.purged).toBe(1);
    await expect(
      fixture.sql.db().select().from(juniorTurnInbox),
    ).resolves.toEqual([]);
    await expect(fixture.sql.db().select().from(juniorTurns)).resolves.toEqual(
      [],
    );
  });

  it("selects and purges a tree whose remaining content is only an agent binding", async () => {
    const dest = await seedDestination(fixture.sql, "private");
    await seedConversation(fixture.sql, {
      conversationId: "binding-root",
      destinationId: dest,
      lastActivityAtMs: BASE_MS,
      title: null,
      channelName: null,
      withContent: false,
    });
    await fixture.sql
      .db()
      .update(juniorConversations)
      .set({ actor: null })
      .where(eq(juniorConversations.conversationId, "binding-root"));
    await seedConversation(fixture.sql, {
      conversationId: "binding-child",
      parentConversationId: "binding-root",
      lastActivityAtMs: BASE_MS,
      title: null,
      channelName: null,
      withContent: false,
    });
    await fixture.sql
      .db()
      .update(juniorConversations)
      .set({ actor: null })
      .where(eq(juniorConversations.conversationId, "binding-child"));
    await fixture.sql.db().insert(juniorAgentBindings).values({
      childConversationId: "binding-child",
      name: "retained-name",
      parentConversationId: "binding-root",
    });

    const result = await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      {
        nowMs: BASE_MS + 30 * DAY_MS,
      },
    );

    expect(result.purged).toBe(1);
    await expect(
      fixture.sql.db().select().from(juniorAgentBindings),
    ).resolves.toEqual([]);
  });

  it("selects a private tree when its only remaining content is a summary or embedding", async () => {
    const destinationId = await seedDestination(fixture.sql, "private");
    await seedConversation(fixture.sql, {
      conversationId: "summary-root",
      destinationId,
      lastActivityAtMs: BASE_MS,
      title: null,
      channelName: null,
      withContent: false,
    });
    await seedConversation(fixture.sql, {
      conversationId: "summary-child",
      parentConversationId: "summary-root",
      lastActivityAtMs: BASE_MS,
      title: null,
      channelName: null,
      withContent: false,
    });
    const treeIds = ["summary-root", "summary-child"];
    await fixture.sql
      .db()
      .update(juniorConversations)
      .set({ actor: null })
      .where(inArray(juniorConversations.conversationId, treeIds));
    await storeConversationMetadataFixture(fixture.sql.db(), {
      conversationId: "summary-child",
      summary: "Private retention summary",
    });
    await seedConversation(fixture.sql, {
      conversationId: "embedding-root",
      destinationId,
      lastActivityAtMs: BASE_MS + 1,
      title: null,
      channelName: null,
      withContent: false,
    });
    await fixture.sql
      .db()
      .update(juniorConversations)
      .set({ actor: null })
      .where(eq(juniorConversations.conversationId, "embedding-root"));
    await fixture.sql
      .db()
      .insert(juniorConversationEmbeddings)
      .values({
        conversationId: "embedding-root",
        throughSeq: 0,
        dimensions: 2,
        embedding: [1, 0],
        model: "test-embedding-model",
        provider: "test-provider",
      });
    const nowMs = BASE_MS + 30 * DAY_MS;

    await expect(
      selectExpiredRoots(fixture.sql, {
        nowMs,
        publicWindowMs: 90 * DAY_MS,
        privateWindowMs: 14 * DAY_MS,
        limit: 10,
      }),
    ).resolves.toEqual([
      expect.objectContaining({ conversationId: "summary-root" }),
      expect.objectContaining({ conversationId: "embedding-root" }),
    ]);
  });

  it("purges up to the batch limit and leaves the remainder for the next run", async () => {
    const dest = await seedDestination(fixture.sql, "private");
    await seedConversation(fixture.sql, {
      conversationId: "a",
      destinationId: dest,
      lastActivityAtMs: BASE_MS,
    });
    await seedConversation(fixture.sql, {
      conversationId: "b",
      destinationId: dest,
      lastActivityAtMs: BASE_MS + DAY_MS,
    });
    await seedConversation(fixture.sql, {
      conversationId: "c",
      destinationId: dest,
      lastActivityAtMs: BASE_MS + 2 * DAY_MS,
    });

    const nowMs = BASE_MS + 30 * DAY_MS;
    const first = await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      { nowMs, limit: 2 },
    );
    expect(first.scanned).toBe(2);
    expect(first.purged).toBe(2);
    // Oldest-activity-first: "a" and "b" go, "c" remains.
    expect(await eventCount(fixture.sql, "a")).toBe(0);
    expect(await eventCount(fixture.sql, "c")).toBe(1);

    const second = await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      { nowMs, limit: 2 },
    );
    expect(second.purged).toBe(1);
    expect(await eventCount(fixture.sql, "c")).toBe(0);

    // Nothing left to do once everything is purged.
    const third = await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      { nowMs, limit: 2 },
    );
    expect(third.purged).toBe(0);
  });

  it("scrubs private metadata but retains public title on purge", async () => {
    const publicDest = await seedDestination(fixture.sql, "public");
    const privateDest = await seedDestination(fixture.sql, "private");
    await seedConversation(fixture.sql, {
      conversationId: "pub",
      destinationId: publicDest,
      lastActivityAtMs: BASE_MS,
      title: "Public title",
    });
    await seedConversation(fixture.sql, {
      conversationId: "priv",
      destinationId: privateDest,
      lastActivityAtMs: BASE_MS,
      title: "Secret title",
    });
    for (const conversationId of ["pub", "priv"]) {
      await storeConversationMetadataFixture(fixture.sql.db(), {
        conversationId,
        summary: `${conversationId} retention summary`,
      });
    }
    const embedding = {
      throughSeq: 0,
      dimensions: 2,
      embedding: [1, 0],
      model: "test-embedding-model",
      provider: "test-provider",
    };
    await fixture.sql
      .db()
      .insert(juniorConversationEmbeddings)
      .values([
        { conversationId: "pub", ...embedding },
        { conversationId: "priv", ...embedding },
      ]);
    // Each Conversation asked a question. Its item is as private as its
    // Conversation.
    const itemIds: Record<string, string> = {};
    for (const conversationId of ["pub", "priv"]) {
      itemIds[conversationId] = (await insertInboxItem(fixture.sql.db(), {
        assignedToEveryone: false,
        assigneeUserIds: [],
        body: `${conversationId} body`,
        conversationIds: [conversationId],
        kind: "notice",
        nowMs: BASE_MS,
        owner: { id: conversationId, kind: "conversation" },
        subject: { id: `${conversationId}-key`, kind: "question" },
        title: `${conversationId} item`,
      }))!.id;
    }

    await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      { nowMs: BASE_MS + 100 * DAY_MS },
    );

    const pub = await readConversation(fixture.sql, "pub");
    expect(pub.transcriptPurgedAt).not.toBe(null);
    expect(pub.title).toBe("Public title");
    expect(pub.channelName).toBe("eng");
    expect(pub.actor).not.toBe(null);

    const priv = await readConversation(fixture.sql, "priv");
    expect(priv.transcriptPurgedAt).not.toBe(null);
    expect(priv.title).toBe(null);
    expect(priv.channelName).toBe(null);
    expect(priv.actor).toBe(null);
    // A public summary survives expiry. A private one is scrubbed with the
    // other metadata, and its embedding goes with it.
    expect(pub.summary).toBe("pub retention summary");
    expect(priv.summary).toBe(null);
    await expect(
      fixture.sql.db().select().from(juniorConversationEmbeddings),
    ).resolves.toMatchObject([{ conversationId: "pub", throughSeq: 0 }]);
    // A metadata task that read the summary before the purge cannot bring
    // its embedding back.
    await storeConversationEmbedding(
      fixture.sql.db(),
      {
        model: "test-embedding-model",
        provider: "test-provider",
        async embedTexts({ texts }) {
          return {
            dimensions: 2,
            model: "test-embedding-model",
            provider: "test-provider",
            vectors: texts.map(() => [1, 0]),
          };
        },
      },
      {
        conversationId: "priv",
        metadata: { summary: "priv retention summary", throughSeq: 0 },
      },
    );
    await expect(
      fixture.sql.db().select().from(juniorConversationEmbeddings),
    ).resolves.toMatchObject([{ conversationId: "pub" }]);
    // A private Inbox item holds content from its Conversation, so it goes
    // with the summary. Its links and its question go with it.
    await expect(
      fixture.sql
        .db()
        .select({ id: juniorInboxItems.id })
        .from(juniorInboxItems),
    ).resolves.toEqual([{ id: itemIds["pub"] }]);
    await expect(
      fixture.sql.db().select().from(juniorInboxItemConversations),
    ).resolves.toMatchObject([{ itemId: itemIds["pub"] }]);
    // The metadata row itself survives the purge.
    expect(priv.conversationId).toBe("priv");
  });

  it("erases a fresh conversation immediately regardless of age", async () => {
    const dest = await seedDestination(fixture.sql, "private");
    await seedConversation(fixture.sql, {
      conversationId: "fresh",
      destinationId: dest,
      lastActivityAtMs: BASE_MS,
      title: "Fresh secret",
    });

    // A daily pass at the same instant would keep it (well inside 14 days).
    const pass = await runRetentionPurge(
      { ...getAppContext(), sql: fixture.sql },
      { nowMs: BASE_MS },
    );
    expect(pass.purged).toBe(0);
    expect(await eventCount(fixture.sql, "fresh")).toBe(1);

    await purgeConversation({ ...getAppContext(), sql: fixture.sql }, "fresh", {
      nowMs: BASE_MS,
    });
    expect(await eventCount(fixture.sql, "fresh")).toBe(0);
    const row = await readConversation(fixture.sql, "fresh");
    expect(row.transcriptPurgedAt).not.toBe(null);
    expect(row.title).toBe(null);
  });
});
