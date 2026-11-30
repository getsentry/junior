import { getAppContext } from "@/app/context";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { setConversationArchive } from "@/api/conversations/archive";
import {
  acceptedConversationMessageSchema,
  conversationDetailReportSchema,
  conversationFeedSchema,
  spaceListSchema,
} from "@/api/schema";
import type { StoredConversationStatus } from "@/chat/conversations/sql/stored-status";
import { setConversationStatus } from "@/chat/conversations/sql/stored-status";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { createSpace } from "@/chat/spaces/store";
import { juniorConversations } from "@/db/schema";
import { cancelWatch, createTimerWatch } from "@/chat/events/store";
import { spawnChildAgent } from "../../../fixtures/child-agents";
import { expectSqlBudget } from "../../../fixtures/sql-budget";
import { webTestActor } from "../../../fixtures/conversation";
import {
  SLACK_DESTINATION,
  failingAgentRunner,
  detailPath,
  createStatusFixture,
  recordSlackRoot,
  watchDeployment,
  IDLE,
} from "../../../fixtures/conversation-status";

/** Set the stored status of Conversations, as the events that set it do. */
async function setStatus(
  conversationIds: string[],
  status: StoredConversationStatus,
) {
  await setConversationStatus(getAppContext().sql.db(), conversationIds, {
    status,
  });
}

describe("conversation tree roll-up", () => {
  it("orders needs_input over failed over working over idle, then stopped or done", async () => {
    const fixture = await createStatusFixture(getAppContext());
    const rootId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000400",
    );
    const childIds = ["agent:roll-up-a", "agent:roll-up-b"];
    for (const childConversationId of childIds) {
      await fixture.conversationStore.createChild({
        childConversationId,
        kind: "task",
        parentConversationId: rootId,
      });
    }
    const [a, b] = childIds as [string, string];
    await setStatus([rootId, a, b], "done");
    await expect(fixture.tree(rootId)).resolves.toEqual({
      treeState: "done",
      watching: false,
    });
    // A child's stop is not the tree's: only the top shows `stopped`.
    await setStatus([a], "stopped");
    await expect(fixture.tree(rootId)).resolves.toMatchObject({
      treeState: "done",
    });
    await expect(fixture.tree(a)).resolves.toMatchObject({
      treeState: "stopped",
    });
    for (const [status, expected] of [
      ["idle", "idle"],
      ["working", "working"],
      ["failed", "failed"],
      ["needs_input", "needs_input"],
    ] as const) {
      await setStatus([b], status);
      await expect(fixture.tree(rootId)).resolves.toMatchObject({
        treeState: expected,
      });
      await expect(fixture.feedTree(rootId)).resolves.toMatchObject({
        treeState: expected,
      });
    }
    // The root's own status covers only its own work.
    await expect(fixture.status(rootId)).resolves.toBe("done");
  });

  it("rolls a grandchild up to its root and parent, not to a sibling", async () => {
    const fixture = await createStatusFixture(getAppContext());
    const rootId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000450",
    );
    const otherRootId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000460",
    );
    const args = {
      conversationStore: fixture.conversationStore,
      destination: SLACK_DESTINATION,
      queue: fixture.queue,
      state: fixture.state,
    };
    const parent = await spawnChildAgent(getAppContext(), {
      ...args,
      parentConversationId: rootId,
      idempotencyKey: "tree-depth-parent",
    });
    const sibling = await spawnChildAgent(getAppContext(), {
      ...args,
      parentConversationId: rootId,
      idempotencyKey: "tree-depth-sibling",
    });
    const grandchild = await spawnChildAgent(getAppContext(), {
      ...args,
      parentConversationId: parent.childConversationId,
      idempotencyKey: "tree-depth-grandchild",
    });
    for (const child of [parent, sibling, grandchild]) {
      fixture.queue.takeMessageFor(child.childConversationId);
    }
    await setStatus([grandchild.childConversationId], "needs_input");

    await expect(fixture.feedTree(rootId)).resolves.toMatchObject({
      treeState: "needs_input",
    });
    await expect(fixture.tree(parent.childConversationId)).resolves.toEqual({
      treeState: "needs_input",
      watching: false,
    });
    // The sibling's own spawned Turn still waits in the queue.
    await expect(fixture.tree(sibling.childConversationId)).resolves.toEqual({
      treeState: "working",
      watching: false,
    });
    await expect(fixture.feedTree(otherRootId)).resolves.toEqual(IDLE);
  });

  it("gives each Thread in the feed its own roll-up", async () => {
    const fixture = await createStatusFixture(getAppContext());
    const rootId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000470",
    );
    for (const childConversationId of ["agent:feed-ask", "agent:feed-done"]) {
      await fixture.conversationStore.createChild({
        childConversationId,
        kind: "thread",
        parentConversationId: rootId,
      });
    }
    await setStatus(["agent:feed-ask"], "needs_input");
    await setStatus(["agent:feed-done"], "done");

    const row = await fixture.feedRow(rootId);
    expect(
      Object.fromEntries(
        (row?.threads ?? []).map((thread) => [
          thread.conversationId,
          { treeState: thread.treeState, watching: thread.watching },
        ]),
      ),
    ).toEqual({
      "agent:feed-ask": { treeState: "needs_input", watching: false },
      "agent:feed-done": { treeState: "done", watching: false },
    });
  });

  it("watches while a pending Timer alone waits, until it ends", async () => {
    const fixture = await createStatusFixture(getAppContext());
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000500",
    );
    const childConversationId = "agent:tree-timer-child";
    await fixture.conversationStore.createChild({
      childConversationId,
      kind: "task",
      parentConversationId: conversationId,
      title: "Check the deployment later",
    });
    const timer = await createTimerWatch(getAppContext(), {
      afterMs: 600_000,
      conversationId: childConversationId,
      intent: "Check the deployment.",
      toolCallId: "tree-timer",
    });
    const watching = { treeState: "idle", watching: true };
    await expect(fixture.tree(conversationId)).resolves.toEqual(watching);
    await expect(fixture.feedTree(conversationId)).resolves.toEqual(watching);
    await expect(fixture.tree(childConversationId)).resolves.toEqual(watching);

    await cancelWatch(getAppContext(), {
      conversationId: childConversationId,
      id: timer.id,
    });
    await expect(fixture.tree(conversationId)).resolves.toEqual(IDLE);

    // A stopped Conversation starts no Turn for its Watches.
    await watchDeployment(getAppContext(), conversationId);
    await expect(fixture.tree(conversationId)).resolves.toEqual(watching);
    const stopped = await fixture.request(
      `${detailPath(conversationId)}/stop`,
      { method: "POST" },
    );
    expect(stopped.status).toBe(200);
    await expect(fixture.status(conversationId)).resolves.toBe("stopped");
    await expect(fixture.tree(conversationId)).resolves.toMatchObject({
      watching: false,
    });
  });

  it("skips archived children and their descendants", async () => {
    const fixture = await createStatusFixture(getAppContext());
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000550",
    );
    const childConversationId = "agent:tree-archived-child";
    const grandchildConversationId = "agent:tree-archived-grandchild";
    await fixture.conversationStore.createChild({
      childConversationId,
      kind: "thread",
      parentConversationId: conversationId,
    });
    await fixture.conversationStore.createChild({
      childConversationId: grandchildConversationId,
      kind: "task",
      parentConversationId: childConversationId,
    });
    await setStatus([conversationId, childConversationId], "done");
    await setStatus([grandchildConversationId], "needs_input");
    await watchDeployment(getAppContext(), childConversationId);
    await expect(fixture.tree(conversationId)).resolves.toEqual({
      treeState: "needs_input",
      watching: true,
    });

    const [child] = await getAppContext()
      .sql.db()
      .select({ lastActivityAt: juniorConversations.lastActivityAt })
      .from(juniorConversations)
      .where(eq(juniorConversations.conversationId, childConversationId));
    await expect(
      setConversationArchive(getAppContext(), {
        applyToChildren: true,
        archived: true,
        conversationId: childConversationId,
        lastSeenAt: child!.lastActivityAt.toISOString(),
      }),
    ).resolves.toMatchObject({ status: "archived" });
    const done = { treeState: "done", watching: false };
    await expect(fixture.tree(conversationId)).resolves.toEqual(done);
    await expect(fixture.feedTree(conversationId)).resolves.toEqual(done);
    // An archived Conversation still counts for itself.
    await expect(fixture.tree(childConversationId)).resolves.toEqual({
      treeState: "done",
      watching: true,
    });
  });

  it("reads the roll-up of a feed page and a detail in one statement", async () => {
    const fixture = await createStatusFixture(getAppContext());
    const conversationId = await recordSlackRoot(
      fixture.conversationStore,
      "1700000000.000600",
    );
    await recordSlackRoot(fixture.conversationStore, "1700000000.000700");
    const addChildren = async (childIds: string[]) => {
      for (const childConversationId of childIds) {
        await fixture.conversationStore.createChild({
          childConversationId,
          kind: "task",
          parentConversationId: conversationId,
        });
      }
    };
    // The feed and the detail keep one budget however big the tree grows.
    const expectBudget = async (tree: {
      treeState: string;
      watching: boolean;
    }) => {
      const feed = await expectSqlBudget(
        () => fixture.request("/api/conversations"),
        { statements: 17, serialRounds: 3 },
      );
      const row = conversationFeedSchema
        .parse(await feed.json())
        .conversations.find((row) => row.conversationId === conversationId);
      expect({ treeState: row?.treeState, watching: row?.watching }).toEqual(
        tree,
      );
      const detail = await expectSqlBudget(
        () => fixture.request(detailPath(conversationId)),
        { statements: 19, serialRounds: 5 },
      );
      const report = conversationDetailReportSchema.parse(await detail.json());
      expect({
        treeState: report.treeState,
        watching: report.watching,
      }).toEqual(tree);
    };

    await addChildren(["agent:tree-budget-a"]);
    await watchDeployment(getAppContext(), "agent:tree-budget-a");
    await expectBudget({ treeState: "idle", watching: true });
    await addChildren([
      "agent:tree-budget-b",
      "agent:tree-budget-c",
      "agent:tree-budget-d",
    ]);
    await setStatus(["agent:tree-budget-d"], "needs_input");
    await expectBudget({ treeState: "needs_input", watching: true });
  });

  it("shows the roll-up of the Lead's tree in its Space list row", async () => {
    const fixture = await createStatusFixture(
      getAppContext(),
      failingAgentRunner,
    );
    const viewer = await resolveViewerUser(getAppContext(), webTestActor.email);
    const space = await createSpace(getAppContext(), {
      creator: viewer!,
      instructions: null,
      name: "Release",
      visibility: "public",
    });
    const spaceTreeState = async () => {
      const response = await fixture.request("/api/spaces");
      expect(response.status).toBe(200);
      return spaceListSchema
        .parse(await response.json())
        .spaces.find((listed) => listed.id === space.id)?.treeState;
    };
    await expect(spaceTreeState()).resolves.toBe("idle");

    const started = await fixture.request("/api/conversations", {
      body: JSON.stringify({
        idempotencyKey: "space-roll-up",
        message: "Check the release.",
        spaceId: space.id,
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(started.status).toBe(200);
    const { conversationId } = acceptedConversationMessageSchema.parse(
      await started.json(),
    );
    await fixture.start("space-roll-up-one-off");
    await expect(spaceTreeState()).resolves.toBe("working");

    await fixture.drain();
    await expect(spaceTreeState()).resolves.toBe("failed");

    const [row] = await getAppContext()
      .sql.db()
      .select({ lastActivityAt: juniorConversations.lastActivityAt })
      .from(juniorConversations)
      .where(eq(juniorConversations.conversationId, conversationId));
    await setConversationArchive(getAppContext(), {
      applyToChildren: false,
      archived: true,
      conversationId,
      lastSeenAt: row!.lastActivityAt.toISOString(),
    });
    // An archived Conversation counts for nothing, and the one-off, which
    // failed too, counts for no Space.
    await expect(spaceTreeState()).resolves.not.toBe("failed");
  });
});
