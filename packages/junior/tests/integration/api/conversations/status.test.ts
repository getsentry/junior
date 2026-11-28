import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONVERSATION_DETAIL_VERSION_HEADER,
  conversationDetailReportSchema,
} from "@/api/schema";
import { getDb } from "@/chat/db";
import { inboxItemOwnedByConversation } from "@/chat/inbox-items/access";
import { getSpaceLead } from "@/chat/lead/conversation";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { setConversationSpace } from "@/chat/spaces/conversations";
import { createSpace } from "@/chat/spaces/store";
import { closeInboxItem, insertInboxItem } from "@/chat/inbox-items/store";
import { cancelWatch } from "@/chat/events/store";
import {
  recordAuthorizationCompleted,
  recordAuthorizationRequested,
} from "@/chat/conversations/projection";
import { runConversationStatusHeartbeat } from "@/chat/conversations/status-heartbeat";
import { recoverConversationWork } from "@/chat/task-execution/heartbeat";
import { CONVERSATION_WORK_STALE_ENQUEUE_MS } from "@/chat/task-execution/store";
import { juniorConversations, juniorInboxItems } from "@/db/schema";
import {
  spawnChildAgent,
  startRunningChildAgent,
} from "../../../fixtures/child-agents";
import { closeConversationFixture } from "../../../fixtures/conversation";
import {
  SLACK_VIEWER,
  SLACK_DESTINATION,
  REQUEST,
  ACTION_ITEM,
  failingAgentRunner,
  lastSeq,
  recordStarterMessage,
  detailPath,
  createStatusFixture,
  recordSlackRoot,
  recordDashboardRoot,
  recordAnswer,
  addItem,
  storedStatus,
  watchDeployment,
} from "../../../fixtures/conversation-status";
import {
  recordTurnCompletion,
  recordTurnFailure,
  recordTurnStart,
} from "../../../fixtures/turn-start";

// Each check pairs the derived status with the stored one. They differ where
// the stored one follows design/conversation-status.md: a failed Turn, a
// stop, a Watch, and a Turn with no result have their own statuses, and an
// Inbox item alone or an unread reply is not `needs_input`.
describe("conversation status", () => {
  afterEach(async () => {
    await closeConversationFixture();
  });

  it("works while input waits, needs input after its Turn fails, and works again for new input", async () => {
    const fixture = await createStatusFixture(failingAgentRunner);
    const conversationId = await fixture.start("status-failed");
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "working",
      stored: "working",
    });

    await fixture.drain();
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "needs_input",
      stored: "failed",
    });
    // The feed reads the same status as the detail, and says the Turn
    // failed.
    await expect(fixture.feedRow(conversationId)).resolves.toMatchObject({
      latestTurnFailed: true,
      status: "needs_input",
    });

    // A failure does not hold input.
    await expect(
      fixture.send(conversationId, "status-failed-retry"),
    ).resolves.toMatchObject({ status: "accepted" });
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "working",
      stored: "working",
    });
  });

  it("fails work whose worker record is lost", async () => {
    const fixture = await createStatusFixture();
    const conversationId = await fixture.start("status-lost-record");
    // Injected fault: Redis loses the work record, so no worker can run the
    // queued Turn. Only the active index still lists the Conversation.
    await fixture.state.delete(`junior:conversation:v2:${conversationId}`);

    await recoverConversationWork({
      nowMs: Date.now() + CONVERSATION_WORK_STALE_ENQUEUE_MS + 1,
      queue: fixture.queue,
      state: fixture.state,
    });
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "needs_input",
      stored: "failed",
    });
  });

  it("needs input while an open action item that it added is open", async () => {
    const fixture = await createStatusFixture();
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000100",
    );
    // A notice that an agent stored before `askUserQuestion` asks nothing.
    await insertInboxItem(getDb(), {
      subject: { id: "notice", kind: "question" },
      owner: { id: conversationId, kind: "conversation" },
      assignedToEveryone: false,
      assigneeUserIds: [],
      body: "No action needed.",
      conversationIds: [conversationId],
      kind: "notice",
      nowMs: Date.now(),
      title: "Release shipped",
    });
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "idle",
    });
    const before = await fixture.request(detailPath(conversationId));
    const version = before.headers.get(CONVERSATION_DETAIL_VERSION_HEADER);
    expect(version).toBeTruthy();

    // askUserQuestion assigns a Participant by default. A Slack Actor without
    // a User adds an item that no one is assigned to, and anyone in the
    // thread can answer it.
    const unassigned = await insertInboxItem(getDb(), {
      subject: { id: "unassigned", kind: "question" },
      owner: { id: conversationId, kind: "conversation" },
      assignedToEveryone: false,
      assigneeUserIds: [],
      body: "Anyone in the thread can answer.",
      conversationIds: [conversationId],
      kind: "action",
      nowMs: Date.now(),
      request: REQUEST,
      title: "Pick a release name",
    });
    // Only the item changed, and a poll with the old version reloads.
    const polled = await fixture.request(detailPath(conversationId), {
      headers: { [CONVERSATION_DETAIL_VERSION_HEADER]: version! },
    });
    expect(polled.status).toBe(200);
    expect(
      conversationDetailReportSchema.parse(await polled.json()).status,
    ).toBe("needs_input");
    await closeInboxItem(getDb(), {
      id: unassigned!.id,
      nowMs: Date.now(),
      status: "dismissed",
    });
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "idle",
    });

    const everyone = await addItem(conversationId, {
      ...ACTION_ITEM,
      assignees: ["everyone"],
    });
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "needs_input",
      stored: "idle",
    });
    await closeInboxItem(getDb(), {
      id: everyone,
      nowMs: Date.now(),
      status: "dismissed",
    });
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "idle",
    });

    const assigned = await addItem(conversationId, ACTION_ITEM);
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "needs_input",
      stored: "idle",
    });
    // The person's answer is input for a new Turn.
    const answered = await fixture.request(
      `/api/inbox-items/${assigned}/actions`,
      {
        body: JSON.stringify({
          action: "submit",
          answer: { values: { q1: ["Yes"] } },
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    expect(answered.status).toBe(200);
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "working",
      stored: "working",
    });
  });

  it("needs input while a Turn waits on a person to sign in", async () => {
    const fixture = await createStatusFixture();
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000150",
    );
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "idle",
    });
    await recordAuthorizationRequested({
      actorId: SLACK_VIEWER.slackUserId,
      authorizationId: "status-sign-in",
      conversationId,
      delivery: "private_link_sent",
      kind: "mcp",
      provider: "notion",
    });
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "needs_input",
      stored: "needs_input",
    });

    // A connection or a later Turn ends the wait. Only the newest request
    // can wait again.
    const signIn = (authorizationId: string) => ({
      actorId: SLACK_VIEWER.slackUserId,
      authorizationId,
      conversationId,
      kind: "mcp" as const,
      provider: "notion",
    });
    await recordAuthorizationCompleted(signIn("status-sign-in"));
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "idle",
    });
    await recordAuthorizationRequested({
      ...signIn("status-sign-in-again"),
      delivery: "private_link_reused",
    });
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "needs_input",
      stored: "needs_input",
    });
    await recordTurnStart(conversationId, "status-sign-in-resumed");
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "idle",
    });
    // A Turn that ends, or fails, after the request also ends the wait. A
    // failed Turn still needs input, so the feed's wait flag shows the end.
    const awaitsSignIn = async () =>
      (await fixture.feedRow(conversationId))?.awaitingAuthorization ?? false;
    await recordAuthorizationRequested({
      ...signIn("status-sign-in-completed"),
      delivery: "private_link_sent",
    });
    await expect(awaitsSignIn()).resolves.toBe(true);
    await recordTurnCompletion(conversationId, "status-sign-in-resumed");
    await expect(awaitsSignIn()).resolves.toBe(false);
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "done",
    });
    await recordAuthorizationRequested({
      ...signIn("status-sign-in-failed"),
      delivery: "private_link_sent",
    });
    await expect(awaitsSignIn()).resolves.toBe(true);
    await recordTurnFailure(conversationId, "status-sign-in-failed-turn");
    await expect(awaitsSignIn()).resolves.toBe(false);
    await recordTurnStart(conversationId, "status-sign-in-retried");
    await recordAuthorizationRequested({
      ...signIn("status-sign-in-expires"),
      delivery: "private_link_sent",
    });
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "needs_input",
      stored: "needs_input",
    });
    // A request waits for one day.
    vi.useFakeTimers({
      now: Date.now() + 24 * 60 * 60 * 1000 + 1_000,
      toFake: ["Date"],
    });
    try {
      // No write ends the wait, so the status heartbeat does. The Turn that
      // started before the request never ended.
      await expect(fixture.statuses(conversationId)).resolves.toEqual({
        derived: "done",
        stored: "needs_input",
      });
      await runConversationStatusHeartbeat(getDb(), Date.now());
      await expect(storedStatus(conversationId)).resolves.toBe("idle");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stores a result as done, a question as needs_input, and a Watch as idle", async () => {
    const fixture = await createStatusFixture();
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000160",
    );
    await recordTurnStart(conversationId, "status-result");
    await recordTurnCompletion(conversationId, "status-result");
    await expect(storedStatus(conversationId)).resolves.toBe("done");

    // The Turn asked a person and ended waiting on the answer.
    await recordTurnStart(conversationId, "status-asked");
    const question = await addItem(conversationId, ACTION_ITEM);
    await recordTurnCompletion(conversationId, "status-asked", {
      awaitingAnswer: true,
    });
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "needs_input",
      stored: "needs_input",
    });
    // The record of a dismiss is a person's message, so the wait ends.
    const dismissed = await fixture.request(
      `/api/inbox-items/${question}/actions`,
      {
        body: JSON.stringify({ action: "dismiss" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    expect(dismissed.status).toBe(200);
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "done",
    });
    // A blocked result is not done.
    await recordTurnStart(conversationId, "status-blocked");
    await recordTurnCompletion(conversationId, "status-blocked", {
      outcome: "blocked",
    });
    await expect(storedStatus(conversationId)).resolves.toBe("idle");
    await recordTurnStart(conversationId, "status-watched");
    await recordTurnCompletion(conversationId, "status-watched");
    await expect(storedStatus(conversationId)).resolves.toBe("done");

    // A result that it delivers while a Watch is live is interim.
    const watch = await watchDeployment(conversationId);
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "idle",
    });
    await cancelWatch({ conversationId, id: watch.id });
    await expect(storedStatus(conversationId)).resolves.toBe("done");

    // No write sees a Watch expire, so the status heartbeat does. It fills
    // a row from before the column, after it copies the row's Watches: a
    // write leaves that row alone.
    await watchDeployment(conversationId);
    await getDb()
      .update(juniorConversations)
      .set({ status: null, watchExpiresAt: null })
      .where(eq(juniorConversations.conversationId, conversationId));
    await recordTurnStart(conversationId, "status-before-column");
    await recordTurnCompletion(conversationId, "status-before-column");
    await expect(storedStatus(conversationId)).resolves.toBeNull();
    await runConversationStatusHeartbeat(getDb(), Date.now());
    await expect(storedStatus(conversationId)).resolves.toBe("idle");
    vi.useFakeTimers({
      now: Date.now() + 3_600_000 + 1_000,
      toFake: ["Date"],
    });
    try {
      await runConversationStatusHeartbeat(getDb(), Date.now());
      await expect(storedStatus(conversationId)).resolves.toBe("done");
    } finally {
      vi.useRealTimers();
    }
  });

  it("dates a sign-in wait with the app clock, not the database clock", async () => {
    // The app clock dates the request, so a clock behind the database's
    // must still see the wait.
    vi.useFakeTimers({
      now: Date.now() - 30 * 24 * 60 * 60 * 1000,
      toFake: ["Date"],
    });
    try {
      const fixture = await createStatusFixture();
      const conversationId = await recordSlackRoot(
        fixture.conversationStore,
        "1700000000.000155",
      );
      await recordAuthorizationRequested({
        actorId: SLACK_VIEWER.slackUserId,
        authorizationId: "status-sign-in-clock",
        conversationId,
        delivery: "private_link_sent",
        kind: "mcp",
        provider: "notion",
      });
      await expect(fixture.statuses(conversationId)).resolves.toEqual({
        derived: "needs_input",
        stored: "needs_input",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("orders needs_input over working over done, and a stop ends the wait", async () => {
    const fixture = await createStatusFixture(failingAgentRunner);
    const conversationId = await fixture.start("status-precedence");
    const item = await addItem(conversationId, ACTION_ITEM);
    // The queued Turn still reads as active, so live views keep polling.
    await expect(fixture.detail(conversationId)).resolves.toMatchObject({
      status: "needs_input",
      turnActive: true,
    });
    await expect(fixture.feedTurnActive(conversationId)).resolves.toBe(true);
    await closeInboxItem(getDb(), {
      id: item,
      nowMs: Date.now(),
      status: "dismissed",
    });
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "working",
      stored: "working",
    });

    await fixture.drain();
    await expect(fixture.detail(conversationId)).resolves.toMatchObject({
      status: "needs_input",
      turnActive: false,
    });

    const stopped = await fixture.request(
      `${detailPath(conversationId)}/stop`,
      {
        method: "POST",
      },
    );
    expect(stopped.status).toBe(200);
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "stopped",
    });
  });

  it("waits on the starter until they read an answer", async () => {
    const fixture = await createStatusFixture();
    const conversationId = await recordDashboardRoot(
      fixture.conversationStore,
      "local:web:status-answer",
    );
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "idle",
    });
    await recordAnswer(conversationId, 1);
    // A dashboard answer waits until the starter reads it.
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "needs_input",
      stored: "idle",
    });
    const before = await fixture.request(detailPath(conversationId));
    const version = before.headers.get(CONVERSATION_DETAIL_VERSION_HEADER);
    expect(version).toBeTruthy();
    const read = await fixture.request(
      `${detailPath(conversationId)}/read-position`,
      {
        body: JSON.stringify({ lastReadSeq: await lastSeq(conversationId) }),
        headers: { "content-type": "application/json" },
        method: "PUT",
      },
    );
    expect(read.status).toBe(200);
    // The read ends the wait, so a poll with the old version reloads.
    const polled = await fixture.request(detailPath(conversationId), {
      headers: { [CONVERSATION_DETAIL_VERSION_HEADER]: version! },
    });
    expect(polled.status).toBe(200);
    expect(
      conversationDetailReportSchema.parse(await polled.json()).status,
    ).toBe("done");

    // A later Message from the starter also reads it.
    await recordAnswer(conversationId, 2);
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "needs_input",
      stored: "idle",
    });
    await recordStarterMessage(conversationId);
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "idle",
    });
  });

  it("finds the latest answer by transcript order, not by time", async () => {
    const fixture = await createStatusFixture();
    const conversationId = await recordDashboardRoot(
      fixture.conversationStore,
      "local:web:status-answer-order",
    );
    await recordAnswer(conversationId, 1);
    const firstSeq = await lastSeq(conversationId);
    // A later answer can carry an earlier time.
    await recordAnswer(conversationId, 2, Date.now() - 60_000);
    const read = await fixture.request(
      `${detailPath(conversationId)}/read-position`,
      {
        body: JSON.stringify({ lastReadSeq: firstSeq }),
        headers: { "content-type": "application/json" },
        method: "PUT",
      },
    );
    expect(read.status).toBe(200);
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "needs_input",
      stored: "idle",
    });
  });

  it("counts an answer that Slack accepted as read", async () => {
    const fixture = await createStatusFixture();
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000250",
    );
    await recordAnswer(conversationId, 1, Date.now(), "slack");
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "idle",
    });
    // A paused root keeps its reply out of Slack, so the starter must read it.
    await recordAnswer(conversationId, 2);
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "needs_input",
      stored: "idle",
    });
  });

  it("counts an old answer with no source as sent to Slack", async () => {
    const fixture = await createStatusFixture();
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000260",
    );
    // Delivery pauses did not exist yet, so the answer reached Slack.
    await recordAnswer(
      conversationId,
      1,
      Date.parse("2026-08-01T00:00:00.000Z"),
    );
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "idle",
    });
  });

  it("waits on the person who started Space work, not the Space's creator", async () => {
    const fixture = await createStatusFixture();
    // Bob creates the Space, so its Lead, the root of all Space work, is his.
    const bob = await resolveViewerUser("bob@example.com");
    const space = await createSpace({
      creator: bob!,
      description: null,
      name: "Release",
      visibility: "public",
    });
    const lead = await getSpaceLead(space.id);
    const target = {
      leadConversationId: lead.conversationId,
      spaceId: space.id,
    };

    // The viewer starts a dashboard Conversation in the Space.
    const dashboard = await recordDashboardRoot(
      fixture.conversationStore,
      "local:web:status-space-starter",
    );
    await expect(setConversationSpace(dashboard, target, null)).resolves.toBe(
      undefined,
    );
    await recordAnswer(dashboard, 1);
    await expect(fixture.statuses(dashboard)).resolves.toEqual({
      derived: "needs_input",
      stored: "idle",
    });
    await expect(fixture.tree(dashboard)).resolves.toMatchObject({
      treeState: "needs_you",
    });
    await recordStarterMessage(dashboard);
    await expect(fixture.statuses(dashboard)).resolves.toEqual({
      derived: "done",
      stored: "idle",
    });

    // Its Thread's answer waits on the same starter.
    const thread = `${dashboard}:thread`;
    await fixture.conversationStore.createChild({
      childConversationId: thread,
      kind: "thread",
      parentConversationId: dashboard,
    });
    await recordAnswer(thread, 1);
    await expect(fixture.tree(thread)).resolves.toMatchObject({
      treeState: "needs_you",
    });

    // A Slack thread that moves into the Space drops its Location, so only
    // the starter's read of an answer counts, as for any child.
    const slack = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000270",
    );
    await expect(setConversationSpace(slack, target, null)).resolves.toBe(
      undefined,
    );
    await recordAnswer(slack, 1, Date.now(), "slack");
    await expect(fixture.statuses(slack)).resolves.toEqual({
      derived: "needs_input",
      stored: "idle",
    });
  });

  it("does not wait on a read when the root has no starter", async () => {
    const fixture = await createStatusFixture();
    const conversationId = await recordDashboardRoot(
      fixture.conversationStore,
      "local:web:status-no-starter",
    );
    await getDb()
      .update(juniorConversations)
      .set({ actorIdentityId: null })
      .where(eq(juniorConversations.conversationId, conversationId));
    await recordAnswer(conversationId, 1);
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "idle",
    });
  });

  it("covers only the Conversation's own work, not its child agents", async () => {
    const fixture = await createStatusFixture();
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000200",
    );
    const args = {
      conversationStore: fixture.conversationStore,
      destination: SLACK_DESTINATION,
      parentConversationId: conversationId,
      queue: fixture.queue,
      state: fixture.state,
    };
    const running = await startRunningChildAgent({
      ...args,
      idempotencyKey: "status-running-child",
    });
    const asking = await spawnChildAgent({
      ...args,
      idempotencyKey: "status-asking-child",
    });
    fixture.queue.takeMessageFor(asking.childConversationId);
    await addItem(asking.childConversationId, ACTION_ITEM);

    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "done",
      stored: "idle",
    });
    await expect(
      fixture.statuses(running.child.childConversationId),
    ).resolves.toEqual({ derived: "working", stored: "working" });
    await expect(fixture.statuses(asking.childConversationId)).resolves.toEqual(
      { derived: "needs_input", stored: "working" },
    );
    // A Task returns its answer to its parent, so nobody reads it.
    const answered = await spawnChildAgent({
      ...args,
      idempotencyKey: "status-answered-child",
    });
    fixture.queue.takeMessageFor(answered.childConversationId);
    await getDb()
      .update(juniorConversations)
      .set({ executionStatus: "idle" })
      .where(
        eq(juniorConversations.conversationId, answered.childConversationId),
      );
    await recordAnswer(answered.childConversationId, 1);
    await expect(
      fixture.statuses(answered.childConversationId),
    ).resolves.toEqual({ derived: "done", stored: "working" });
    // A Task stored before `kind` existed is still a Task.
    await getDb()
      .update(juniorConversations)
      .set({ kind: null })
      .where(
        eq(juniorConversations.conversationId, answered.childConversationId),
      );
    await expect(
      fixture.statuses(answered.childConversationId),
    ).resolves.toEqual({ derived: "done", stored: "working" });
  });

  it("keeps the status of an archived Conversation", async () => {
    const fixture = await createStatusFixture();
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000300",
    );
    await addItem(conversationId, ACTION_ITEM);
    const detail = conversationDetailReportSchema.parse(
      await (await fixture.request(detailPath(conversationId))).json(),
    );

    const archived = await fixture.request(
      `${detailPath(conversationId)}/archive`,
      {
        body: JSON.stringify({ archived: true, lastSeenAt: detail.lastSeenAt }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      },
    );
    expect(archived.status).toBe(200);
    await expect(fixture.statuses(conversationId)).resolves.toEqual({
      derived: "needs_input",
      stored: "stopped",
    });
    const [item] = await getDb()
      .select({ status: juniorInboxItems.status })
      .from(juniorInboxItems)
      .where(inboxItemOwnedByConversation(conversationId));
    expect(item?.status).toBe("open");
  });
});
