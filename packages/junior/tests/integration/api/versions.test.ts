import { and, eq, max } from "drizzle-orm";
import { expectSqlBudget } from "../../fixtures/sql-budget";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { seedDashboardScale } from "../../fixtures/dashboard-scale";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import {
  CONVERSATION_VERSION_HEADER,
  type Versions,
  VERSIONS_THREAD_LIMIT,
  versionsSchema,
} from "@/api/schema";
import { setThreadArchive } from "@/threads/archive";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { setThreadTitle } from "@/threads/sql/title";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { juniorThreadEvents, juniorThreads } from "@/db/schema";
import { insertInboxItem, takeInboxItem } from "@/inbox/store";
import { closeInboxItem } from "@/inbox/close";
import { appendInboundMessage } from "@/chat/task-execution/store";
import {
  appendVisibleHistory,
  createChild,
  recordRoot,
} from "../../fixtures/dashboard-reporting";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

const OWN = "slack:CVERSIONS:own";
const OTHER = "slack:CVERSIONS:other";
const SLACK_ACTOR = {
  email: "ana@example.com",
  slackUserId: "UANA",
  teamId: "TREPORTING",
};

async function authenticatedApi() {
  const viewer = await resolveViewerUser(testApp(), SLACK_ACTOR.email);
  if (!viewer) throw new Error("missing viewer");
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  app.route("/", createJuniorApi({ app: testApp() }));
  return { app, viewer };
}

async function childAgentTurn(conversationId: string, atMs: number) {
  await testApp().stores.events.append(conversationId, [
    {
      data: {
        type: "tool_execution_started",
        toolCallId: `${conversationId}:tool-${atMs}`,
        toolName: "search",
      },
      createdAtMs: atMs,
    },
  ]);
  await testApp().stores.conversations.recordExecution({
    conversationId,
    createdAtMs: atMs,
    execution: {
      runId: `${conversationId}:run`,
      status: "running",
      updatedAtMs: atMs,
    },
    lastActivityAtMs: atMs,
    metrics: { durationMs: 50 },
    source: "slack",
    updatedAtMs: atMs,
  });
}

async function readVersions(
  app: Awaited<ReturnType<typeof authenticatedApi>>["app"],
  conversationIds: string[],
) {
  return versionsSchema.parse(
    await (
      await app.request(
        `http://localhost/api/versions?${new URLSearchParams({ threadIds: conversationIds.join(",") })}`,
      )
    ).json(),
  );
}

function changed(
  before: Record<string, string | undefined>,
  after: Record<string, string | undefined>,
) {
  return Object.keys({ ...before, ...after })
    .filter((key) => before[key] !== after[key])
    .sort();
}

function feedMoved(
  before: Pick<Versions, "threads">,
  after: Pick<Versions, "threads">,
) {
  const parts = new Set(before.threads.split(" "));
  return after.threads
    .split(" ")
    .filter((part) => !parts.has(part))
    .map((part) => part.split(":")[0] ?? part)
    .sort();
}

describe("versions API", () => {
  it("moves only the token whose read changed", async () => {
    const { app, viewer } = await authenticatedApi();
    await recordRoot(testApp(), OWN, "private", SLACK_ACTOR);
    await recordRoot(testApp(), OTHER, "private");
    const read = async (conversationId = OWN) => {
      const { threadDetails: conversationDetails, ...tokens } =
        await readVersions(app, [conversationId]);
      return { ...tokens, conversation: conversationDetails[conversationId] };
    };
    const detailVersion = async () =>
      (await app.request(`http://localhost/api/threads/${OWN}`)).headers.get(
        CONVERSATION_VERSION_HEADER,
      );

    const detail = await detailVersion();
    await seedDashboardScale(testApp());
    const first = await expectSqlBudget(() => read(), {
      statements: 1,
      serialRounds: 1,
    });
    expect(await read()).toEqual(first);
    expect(detail).toBe(first.conversation);
    expect(
      (await read("slack:CVERSIONS:missing")).conversation,
    ).toBeUndefined();

    await appendVisibleHistory(testApp(), OTHER);
    expect(await read()).toEqual(first);

    await createChild(testApp(), {
      childConversationId: `${OWN}:child`,
      parentConversationId: OWN,
    });
    const withChild = await read();
    expect(changed(first, withChild)).toEqual(["conversation", "threads"]);
    expect(feedMoved(first, withChild)).toEqual(["status", "threads"]);
    expect(await detailVersion()).toBe(withChild.conversation);

    await childAgentTurn(`${OWN}:child`, 20);
    const withChildTurn = await read();
    expect(changed(withChild, withChildTurn)).toEqual([
      "conversation",
      "threads",
    ]);
    expect(feedMoved(withChild, withChildTurn)).toEqual(["threads"]);
    expect(await detailVersion()).toBe(withChildTurn.conversation);

    await appendInboundMessage(testApp(), {
      state: testApp().state,
      message: {
        conversationId: OWN,
        createdAtMs: 10,
        delivery: "defer",
        inboundMessageId: `${OWN}:input`,
        input: { text: "Any news?" },
        receivedAtMs: 10,
        source: "slack",
      },
      nowMs: 10,
    });
    const withInput = await read();
    expect(changed(withChildTurn, withInput)).toEqual([
      "conversation",
      "threads",
    ]);

    const pinned = await app.request(
      `http://localhost/api/threads/${OWN}/pin`,
      {
        body: JSON.stringify({ pinned: true }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      },
    );
    expect(pinned.status).toBe(200);
    const withPin = await read();
    expect(changed(withInput, withPin)).toEqual(["conversation", "threads"]);
    expect(feedMoved(withInput, withPin)).toEqual(["pin"]);
    expect(await detailVersion()).toBe(withPin.conversation);

    const item = await insertInboxItem(testApp(), testApp().sql.db(), {
      subject: { id: "versions:approve", kind: "question" },
      owner: { id: OWN, kind: "conversation" },
      assignedToEveryone: false,
      assigneeUserIds: [viewer.id],
      body: "Approve the change.",
      conversationIds: [OWN],
      kind: "action",
      nowMs: Date.parse("2026-10-01T12:00:00.000Z"),
      request: {
        fields: [
          {
            id: "decision",
            kind: "choice",
            label: "Decision",
            options: [{ label: "Approve" }, { label: "Reject" }],
          },
        ],
        question: "Approve the change?",
      },
      title: "Approve",
    });
    const withItem = await read();
    expect(changed(withPin, withItem)).toEqual([
      "conversation",
      "inboxItems",
      "threads",
    ]);
    await closeInboxItem(testApp().sql.db(), {
      id: item!.id,
      nowMs: Date.parse("2026-10-01T12:01:00.000Z"),
      status: "done",
    });
    const closed = await read();
    expect(changed(withItem, closed)).toEqual([
      "conversation",
      "inboxItems",
      "threads",
    ]);

    const nowMs = Math.floor(Date.now() / 60_000) * 60_000 - 120_000;
    const [root] = await testApp()
      .sql.db()
      .select({ actorIdentityId: juniorThreads.actorIdentityId })
      .from(juniorThreads)
      .where(eq(juniorThreads.conversationId, OWN));
    const actorIdentityId = root!.actorIdentityId ?? undefined;
    await testApp().stores.conversations.recordExecution({
      actorIdentityId,
      conversationId: OWN,
      createdAtMs: nowMs,
      execution: { runId: "turn-1", status: "idle", updatedAtMs: nowMs },
      lastActivityAtMs: nowMs,
      metrics: { durationMs: 100, usage: { cost: { total: 0.5 } } },
      source: "slack",
      updatedAtMs: nowMs,
    });
    const withTurn = await read();
    expect(changed(closed, withTurn)).toEqual([
      "conversation",
      "spend",
      "threads",
    ]);

    await testApp().stores.conversations.recordExecution({
      actorIdentityId,
      conversationId: `${OWN}:child`,
      createdAtMs: nowMs,
      execution: { runId: "task-turn", status: "idle", updatedAtMs: nowMs },
      lastActivityAtMs: nowMs,
      metrics: { durationMs: 100, usage: { cost: { total: 0.25 } } },
      source: "slack",
      updatedAtMs: nowMs,
    });
    const withTaskCost = await read();
    expect(changed(withTurn, withTaskCost)).toEqual([
      "conversation",
      "spend",
      "threads",
    ]);
    expect(feedMoved(withTurn, withTaskCost)).toEqual(["threads"]);

    await testApp().stores.conversations.recordExecution({
      actorIdentityId,
      conversationId: `${OWN}:child`,
      createdAtMs: nowMs,
      execution: { runId: "task-turn", status: "idle", updatedAtMs: nowMs + 1 },
      lastActivityAtMs: nowMs,
      metrics: {
        durationMs: 400,
        usage: { cost: { total: 0.25 }, inputTokens: 900, outputTokens: 90 },
      },
      source: "slack",
      updatedAtMs: nowMs + 1,
    });
    const withTaskCheckpoint = await read();
    expect(changed(withTaskCost, withTaskCheckpoint)).toEqual([
      "conversation",
      "threads",
    ]);

    const rootToolEvent = async (atMs: number) => {
      await testApp().stores.events.append(OWN, [
        {
          data: {
            type: "tool_execution_started",
            toolCallId: `${OWN}:tool-${atMs}`,
            toolName: "search",
          },
          createdAtMs: atMs,
        },
      ]);
      return await read();
    };
    const withRootTool = await rootToolEvent(nowMs + 30_000);
    expect(changed(withTaskCheckpoint, withRootTool)).toEqual([
      "conversation",
      "threads",
    ]);
    expect(feedMoved(withTaskCheckpoint, withRootTool)).toEqual(["status"]);
    const nextMinute = await rootToolEvent(nowMs + 60_000);
    expect(changed(withRootTool, nextMinute)).toEqual([
      "conversation",
      "threads",
    ]);
    expect(feedMoved(withRootTool, nextMinute)).toEqual(["activity", "status"]);

    const rootTurn = async (status: "idle" | "running", atMs: number) => {
      await testApp().stores.conversations.recordExecution({
        conversationId: OWN,
        createdAtMs: atMs,
        execution: { runId: "turn-2", status, updatedAtMs: atMs },
        lastActivityAtMs: atMs,
        metrics: { durationMs: 50 },
        source: "slack",
        updatedAtMs: atMs,
      });
      return await read();
    };
    const running = await rootTurn("running", nowMs + 60_000);
    expect(feedMoved(nextMinute, running)).toEqual(["activity", "status"]);
    const liveEvent = await rootToolEvent(nowMs + 120_000);
    expect(changed(running, liveEvent)).toEqual(["conversation"]);
    const turnEnded = await rootTurn("idle", nowMs + 120_000);
    expect(feedMoved(liveEvent, turnEnded)).toEqual(["activity", "status"]);

    const threadId = `${OWN}:thread`;
    await createChild(testApp(), {
      childConversationId: threadId,
      kind: "thread",
      parentConversationId: OWN,
    });
    const withThread = await read();
    const threadTurn = async (status: "idle" | "running", atMs: number) => {
      await testApp().stores.events.append(threadId, [
        {
          data: {
            type: "tool_execution_started",
            toolCallId: `${threadId}:tool-${atMs}`,
            toolName: "search",
          },
          createdAtMs: atMs,
        },
      ]);
      await testApp().stores.conversations.recordExecution({
        conversationId: threadId,
        createdAtMs: atMs,
        execution: { runId: "thread-turn", status, updatedAtMs: atMs },
        lastActivityAtMs: atMs,
        metrics: { durationMs: 50 },
        source: "slack",
        updatedAtMs: atMs,
      });
      return await read();
    };
    const threadRunning = await threadTurn("running", nowMs + 180_000);
    expect(feedMoved(withThread, threadRunning)).toEqual(["threads"]);
    const threadEvent = await threadTurn("running", nowMs + 240_000);
    expect(changed(threadRunning, threadEvent)).toEqual(["conversation"]);
    await setThreadTitle(testApp().sql, threadId, "Deploy check");
    const threadTitled = await read();
    expect(feedMoved(threadEvent, threadTitled)).toEqual(["threads"]);
    const threadEnded = await threadTurn("idle", nowMs + 240_000);
    expect(feedMoved(threadTitled, threadEnded)).toEqual(["threads"]);
    const threadRestarted = await threadTurn("running", nowMs + 250_000);
    expect(
      await setThreadArchive(testApp(), {
        applyToChildren: false,
        archived: true,
        conversationId: threadId,
        lastSeenAt: new Date(nowMs + 250_000).toISOString(),
      }),
    ).toMatchObject({ status: "archived" });
    expect(feedMoved(threadRestarted, await read())).toEqual(["threads"]);

    const taskTurn = async (status: "idle" | "running", atMs: number) => {
      await testApp().stores.conversations.recordExecution({
        conversationId: `${OWN}:child`,
        createdAtMs: atMs,
        execution: { runId: "task-turn-2", status, updatedAtMs: atMs },
        lastActivityAtMs: atMs,
        metrics: { durationMs: 50 },
        source: "slack",
        updatedAtMs: atMs,
      });
      return await read();
    };
    const taskRunning = await taskTurn("running", nowMs + 300_000);
    expect(feedMoved(threadEnded, taskRunning)).toEqual(["threads"]);
    const everyone = await insertInboxItem(testApp(), testApp().sql.db(), {
      owner: { id: `${OWN}:child`, kind: "conversation" },
      assignedToEveryone: false,
      assigneeUserIds: [],
      body: "Anyone may approve.",
      conversationIds: [`${OWN}:child`],
      subject: { id: "versions:everyone", kind: "question" },
      kind: "action",
      nowMs: nowMs + 300_000,
      request: {
        fields: [
          {
            id: "decision",
            kind: "choice",
            label: "Decision",
            options: [{ label: "Approve" }, { label: "Reject" }],
          },
        ],
        question: "Approve the task?",
      },
      title: "Approve the task",
    });
    const withEveryone = await read();
    const bob = await resolveViewerUser(testApp(), "bob@example.com");
    expect(
      await takeInboxItem(testApp().sql.db(), {
        id: everyone!.id,
        nowMs: nowMs + 301_000,
        userId: bob!.id,
      }),
    ).toBe(true);
    const taken = await read();
    expect(feedMoved(withEveryone, taken)).toEqual(["threads"]);
    await closeInboxItem(testApp().sql.db(), {
      id: everyone!.id,
      nowMs: nowMs + 302_000,
      status: "done",
    });
    const taskItemClosed = await read();
    const taskEnded = await taskTurn("idle", nowMs + 300_000);
    expect(feedMoved(taskItemClosed, taskEnded)).toEqual(["threads"]);

    await appendVisibleHistory(testApp(), OWN, "Root answer");
    await testApp().stores.events.append(OWN, [
      {
        data: {
          type: "tool_execution_started",
          toolCallId: `${OWN}:later-tool`,
          toolName: "search",
        },
        createdAtMs: nowMs + 1,
      },
    ]);
    const withReply = await read();
    expect(changed(taskEnded, withReply)).toEqual(["conversation", "threads"]);

    const [reply] = await testApp()
      .sql.db()
      .select({ seq: max(juniorThreadEvents.seq) })
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.conversationId, OWN),
          eq(juniorThreadEvents.type, "message"),
        ),
      );
    const reportRead = async (lastReadSeq: number) =>
      (
        await app.request(`http://localhost/api/threads/${OWN}/read-position`, {
          body: JSON.stringify({ lastReadSeq }),
          headers: { "content-type": "application/json" },
          method: "PUT",
        })
      ).json();
    expect(await reportRead(reply!.seq!)).toEqual({
      lastReadSeq: reply!.seq!,
    });
    expect(changed(withReply, await read())).toEqual([]);
  });
  it("moves the feed when a row outside the page starts to need a person", async () => {
    const { app } = await authenticatedApi();
    const db = testApp().sql.db();
    const nowMs = Date.now();
    await recordRoot(testApp(), OWN, "private", SLACK_ACTOR);
    await db
      .update(juniorThreads)
      .set({ lastActivityAt: new Date(nowMs - 60 * 60_000) })
      .where(eq(juniorThreads.conversationId, OWN));
    for (let index = 0; index < 50; index += 1) {
      const conversationId = `slack:CVERSIONS:newer-${index}`;
      await recordRoot(testApp(), conversationId, "private", SLACK_ACTOR);
      await db
        .update(juniorThreads)
        .set({ lastActivityAt: new Date(nowMs - index * 60_000) })
        .where(eq(juniorThreads.conversationId, conversationId));
    }
    const taskId = `${OWN}:child`;
    await createChild(testApp(), {
      childConversationId: taskId,
      parentConversationId: OWN,
    });
    const before = await readVersions(app, []);
    await setThreadStatus(db, [taskId], { status: "needs_input" });
    const after = await readVersions(app, []);
    expect(feedMoved(before, after)).toEqual(["needsPerson"]);
  });

  it("reads a token for each Conversation on screen in one statement", async () => {
    const { app } = await authenticatedApi();
    await recordRoot(testApp(), OWN, "private", SLACK_ACTOR);
    await recordRoot(testApp(), OTHER, "private");
    const missing = "slack:CVERSIONS:missing";
    const onScreen = [
      OWN,
      OTHER,
      missing,
      ...Array.from(
        { length: VERSIONS_THREAD_LIMIT - 3 },
        (_, index) => `slack:CVERSIONS:absent-${index}`,
      ),
    ];
    const detailVersion = async (conversationId: string) =>
      (
        await app.request(
          `http://localhost/api/threads/${encodeURIComponent(conversationId)}`,
        )
      ).headers.get(CONVERSATION_VERSION_HEADER);

    await seedDashboardScale(testApp());
    const first = await expectSqlBudget(() => readVersions(app, onScreen), {
      statements: 1,
      serialRounds: 1,
    });
    expect(first.threadDetails).toEqual({
      [OTHER]: await detailVersion(OTHER),
      [OWN]: await detailVersion(OWN),
    });

    await appendVisibleHistory(testApp(), OTHER);
    const next = await readVersions(app, onScreen);
    expect(next.threadDetails[OWN]).toBe(first.threadDetails[OWN]);
    expect(next.threadDetails[OTHER]).not.toBe(first.threadDetails[OTHER]);
    expect(next.threadDetails[OTHER]).toBe(await detailVersion(OTHER));

    const tooMany = await app.request(
      `http://localhost/api/versions?${new URLSearchParams({ threadIds: [...onScreen, "slack:CVERSIONS:extra"].join(",") })}`,
    );
    expect(tooMany.status).toBe(400);
  });
});
