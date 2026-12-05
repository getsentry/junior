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
  VERSIONS_CONVERSATION_LIMIT,
  versionsSchema,
} from "@/api/schema";
import { setConversationArchive } from "@/api/conversations/archive";
import { setConversationStatus } from "@/chat/conversations/sql/stored-status";
import { setConversationTitle } from "@/chat/conversations/sql/title";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { juniorConversationEvents, juniorConversations } from "@/db/schema";
import { insertInboxItem, takeInboxItem } from "@/chat/inbox-items/store";
import { closeInboxItem } from "@/chat/inbox-items/close";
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

/** Record a child agent Turn: an Event and its running execution. */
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
        `http://localhost/api/versions?${new URLSearchParams({ conversationIds: conversationIds.join(",") })}`,
      )
    ).json(),
  );
}

/** Name the tokens that differ between two reads. */
function changed(
  before: Record<string, string | undefined>,
  after: Record<string, string | undefined>,
) {
  return Object.keys({ ...before, ...after })
    .filter((key) => before[key] !== after[key])
    .sort();
}

/** Name the feed-row inputs whose part of the feed token differs. */
function feedMoved(
  before: Pick<Versions, "conversations">,
  after: Pick<Versions, "conversations">,
) {
  const parts = new Set(before.conversations.split(" "));
  return after.conversations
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
    // The one Conversation's token reads as `conversation`, so each step
    // names the tokens that moved.
    const read = async (conversationId = OWN) => {
      const { conversationDetails, ...tokens } = await readVersions(app, [
        conversationId,
      ]);
      return { ...tokens, conversation: conversationDetails[conversationId] };
    };
    const detailVersion = async () =>
      (
        await app.request(`http://localhost/api/conversations/${OWN}`)
      ).headers.get(CONVERSATION_VERSION_HEADER);

    const detail = await detailVersion();
    await seedDashboardScale(testApp());
    const first = await expectSqlBudget(() => read(), {
      statements: 1,
      serialRounds: 1,
    });
    expect(await read()).toEqual(first);
    expect(detail).toBe(first.conversation);
    // A Conversation that does not exist has no token.
    expect(
      (await read("slack:CVERSIONS:missing")).conversation,
    ).toBeUndefined();

    // Another person's Conversation is outside the viewer's feed.
    await appendVisibleHistory(testApp(), OTHER);
    expect(await read()).toEqual(first);

    // Starting a child agent adds a tree member and writes Events to the
    // root. The feed token holds the stored version of each idle member, so
    // it moves with the tree token.
    await createChild(testApp(), {
      childConversationId: `${OWN}:child`,
      parentConversationId: OWN,
    });
    const withChild = await read();
    expect(changed(first, withChild)).toEqual([
      "conversation",
      "conversations",
    ]);
    expect(feedMoved(first, withChild)).toEqual(["status", "threads"]);
    expect(await detailVersion()).toBe(withChild.conversation);

    // A child agent's Turn writes only its own row, so the feed token moves
    // only its tree input.
    await childAgentTurn(`${OWN}:child`, 20);
    const withChildTurn = await read();
    expect(changed(withChild, withChildTurn)).toEqual([
      "conversation",
      "conversations",
    ]);
    expect(feedMoved(withChild, withChildTurn)).toEqual(["threads"]);
    expect(await detailVersion()).toBe(withChildTurn.conversation);

    // Input that waits in the mailbox of an idle Conversation is part of its
    // detail, so it moves the tree token.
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
      "conversations",
    ]);

    // A pin writes no detail version, but the feed and the detail show it.
    const pinned = await app.request(
      `http://localhost/api/conversations/${OWN}/pin`,
      {
        body: JSON.stringify({ pinned: true }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      },
    );
    expect(pinned.status).toBe(200);
    const withPin = await read();
    expect(changed(withInput, withPin)).toEqual([
      "conversation",
      "conversations",
    ]);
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
    // An open item is a status input, so the detail moves too. The feed row
    // moves from `working` to `needs_input`, which outranks it.
    const withItem = await read();
    expect(changed(withPin, withItem)).toEqual([
      "conversation",
      "conversations",
      "inboxItems",
    ]);
    await closeInboxItem(testApp().sql.db(), {
      id: item!.id,
      nowMs: Date.parse("2026-10-01T12:01:00.000Z"),
      status: "done",
    });
    const closed = await read();
    expect(changed(withItem, closed)).toEqual([
      "conversation",
      "conversations",
      "inboxItems",
    ]);

    // A recorded Turn changes the viewer's spend. It starts on a whole
    // minute in the past, so the Events below stay in the spend window and
    // in a known minute.
    const nowMs = Math.floor(Date.now() / 60_000) * 60_000 - 120_000;
    const [root] = await testApp()
      .sql.db()
      .select({ actorIdentityId: juniorConversations.actorIdentityId })
      .from(juniorConversations)
      .where(eq(juniorConversations.conversationId, OWN));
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
      "conversations",
      "spend",
    ]);

    // A Task Turn runs as the person whose Turn started it, so the cost of
    // the viewer's own Task moves spend. It writes the Task's row, so the
    // feed moves only its tree input.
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
      "conversations",
      "spend",
    ]);
    expect(feedMoved(withTurn, withTaskCost)).toEqual(["threads"]);

    // A checkpoint rewrites every metric row of its Turn. One that adds
    // time and tokens but no cost does not move spend.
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
      "conversations",
    ]);

    // Each Event writes the root's row. An idle row's token holds its
    // stored version, so each one moves the status input. Its age shows in
    // whole minutes, so the activity input moves when the minute changes.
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
      "conversations",
    ]);
    expect(feedMoved(withTaskCheckpoint, withRootTool)).toEqual(["status"]);
    const nextMinute = await rootToolEvent(nowMs + 60_000);
    expect(changed(withRootTool, nextMinute)).toEqual([
      "conversation",
      "conversations",
    ]);
    expect(feedMoved(withRootTool, nextMinute)).toEqual(["activity", "status"]);

    // A running row shows that it runs in place of its age, so the Events
    // of a live Turn do not move the feed. Its end moves the status.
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

    // A running Thread row also shows that it runs in place of its age, so
    // the Events of its live Turn do not move the feed. Its start and end
    // move the Thread's status.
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
    // A live Turn can name its Thread, and the Thread row shows the name.
    await setConversationTitle(testApp().sql, threadId, "Deploy check");
    const threadTitled = await read();
    expect(feedMoved(threadEvent, threadTitled)).toEqual(["threads"]);
    const threadEnded = await threadTurn("idle", nowMs + 240_000);
    expect(feedMoved(threadTitled, threadEnded)).toEqual(["threads"]);
    // An archive hides a running Thread from the feed.
    const threadRestarted = await threadTurn("running", nowMs + 250_000);
    expect(
      await setConversationArchive(testApp(), {
        applyToChildren: false,
        archived: true,
        conversationId: threadId,
        lastSeenAt: new Date(nowMs + 250_000).toISOString(),
      }),
    ).toMatchObject({ status: "archived" });
    expect(feedMoved(threadRestarted, await read())).toEqual(["threads"]);

    // A Task has no row, but its work moves the root's tree state.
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
    // A take changes whom a running Task's item up for grabs waits on. The
    // Conversation is private, so the item has no assignees: it cannot name
    // Everyone yet.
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

    // A reply changes the feed row but costs nothing, so spend stays.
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
    expect(changed(taskEnded, withReply)).toEqual([
      "conversation",
      "conversations",
    ]);

    // Reading moves the read position, which no feed row shows.
    const [reply] = await testApp()
      .sql.db()
      .select({ seq: max(juniorConversationEvents.seq) })
      .from(juniorConversationEvents)
      .where(
        and(
          eq(juniorConversationEvents.conversationId, OWN),
          eq(juniorConversationEvents.type, "message"),
        ),
      );
    const reportRead = async (lastReadSeq: number) =>
      (
        await app.request(
          `http://localhost/api/conversations/${OWN}/read-position`,
          {
            body: JSON.stringify({ lastReadSeq }),
            headers: { "content-type": "application/json" },
            method: "PUT",
          },
        )
      ).json();
    expect(await reportRead(reply!.seq!)).toEqual({
      lastReadSeq: reply!.seq!,
    });
    expect(changed(withReply, await read())).toEqual([]);
  });
  it("moves the feed when a row outside the page starts to need a person", async () => {
    const { app } = await authenticatedApi();
    const db = testApp().sql.db();
    // One older root, behind a full page of newer ones.
    const nowMs = Date.now();
    await recordRoot(testApp(), OWN, "private", SLACK_ACTOR);
    await db
      .update(juniorConversations)
      .set({ lastActivityAt: new Date(nowMs - 60 * 60_000) })
      .where(eq(juniorConversations.conversationId, OWN));
    for (let index = 0; index < 50; index += 1) {
      const conversationId = `slack:CVERSIONS:newer-${index}`;
      await recordRoot(testApp(), conversationId, "private", SLACK_ACTOR);
      await db
        .update(juniorConversations)
        .set({ lastActivityAt: new Date(nowMs - index * 60_000) })
        .where(eq(juniorConversations.conversationId, conversationId));
    }
    const taskId = `${OWN}:child`;
    await createChild(testApp(), {
      childConversationId: taskId,
      parentConversationId: OWN,
    });
    const before = await readVersions(app, []);
    // A Task's status moves no root's activity, so the root stays off the
    // page, but it now joins the first page as a row that needs a person.
    await setConversationStatus(db, [taskId], { status: "needs_input" });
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
        { length: VERSIONS_CONVERSATION_LIMIT - 3 },
        (_, index) => `slack:CVERSIONS:absent-${index}`,
      ),
    ];
    const detailVersion = async (conversationId: string) =>
      (
        await app.request(
          `http://localhost/api/conversations/${encodeURIComponent(conversationId)}`,
        )
      ).headers.get(CONVERSATION_VERSION_HEADER);

    await seedDashboardScale(testApp());
    const first = await expectSqlBudget(() => readVersions(app, onScreen), {
      statements: 1,
      serialRounds: 1,
    });
    // Each token is the one that the detail report sends. A Conversation
    // that does not exist has no entry.
    expect(first.conversationDetails).toEqual({
      [OTHER]: await detailVersion(OTHER),
      [OWN]: await detailVersion(OWN),
    });

    // A change to one Conversation moves only its token.
    await appendVisibleHistory(testApp(), OTHER);
    const next = await readVersions(app, onScreen);
    expect(next.conversationDetails[OWN]).toBe(first.conversationDetails[OWN]);
    expect(next.conversationDetails[OTHER]).not.toBe(
      first.conversationDetails[OTHER],
    );
    expect(next.conversationDetails[OTHER]).toBe(await detailVersion(OTHER));

    // One read covers at most the cap.
    const tooMany = await app.request(
      `http://localhost/api/versions?${new URLSearchParams({ conversationIds: [...onScreen, "slack:CVERSIONS:extra"].join(",") })}`,
    );
    expect(tooMany.status).toBe(400);
  });
});
