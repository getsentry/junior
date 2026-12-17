import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { setThreadArchive } from "@/threads/archive";
import {
  acceptedThreadMessageSchema,
  threadDetailReportSchema,
  threadFeedSchema,
  spaceListSchema,
} from "@/api/schema";
import type { StoredThreadStatus } from "@/threads/sql/stored-status";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { spaceSchema } from "@/spaces/schema/space";
import { juniorThreads } from "@/db/schema";
import { cancelWatch, createTimerWatch } from "@/chat/events/store";
import { spawnChildAgent } from "../../../fixtures/child-agents";
import { expectSqlBudget } from "../../../fixtures/sql-budget";
import {
  SLACK_DESTINATION,
  detailPath,
  createStatusFixture,
  recordSlackRoot,
  watchDeployment,
  IDLE,
} from "../../../fixtures/thread-status";
import { useAppContext } from "../../../fixtures/app-context";
import { useAcceptingQueue } from "../../../fixtures/accepting-queue";
import { createEngineFixture } from "../../../fixtures/engine";

const queueUrl = useAcceptingQueue();
const testApp = useAppContext(() => ({
  options: { queue: { apiUrl: queueUrl() } },
}));

async function setStatus(threadIds: string[], status: StoredThreadStatus) {
  await setThreadStatus(testApp().sql.db(), threadIds, {
    status,
  });
}

describe("conversation tree roll-up", () => {
  it("orders needs_input over failed over working over idle, then stopped or done", async () => {
    const fixture = await createStatusFixture(testApp());
    const rootId = await recordSlackRoot(
      fixture.threadStore,
      "1700000000.000400",
    );
    const childIds = ["agent:roll-up-a", "agent:roll-up-b"];
    for (const childThreadId of childIds) {
      await fixture.threadStore.createChild({
        childThreadId,
        kind: "task",
        parentThreadId: rootId,
      });
    }
    const [a, b] = childIds as [string, string];
    await setStatus([rootId, a, b], "done");
    await expect(fixture.tree(rootId)).resolves.toEqual({
      treeState: "done",
      watching: false,
    });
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
    await expect(fixture.status(rootId)).resolves.toBe("done");
  });

  it("rolls a grandchild up to its root and parent, not to a sibling", async () => {
    const fixture = await createStatusFixture(testApp());
    const rootId = await recordSlackRoot(
      fixture.threadStore,
      "1700000000.000450",
    );
    const otherRootId = await recordSlackRoot(
      fixture.threadStore,
      "1700000000.000460",
    );
    const args = {
      threadStore: fixture.threadStore,
      destination: SLACK_DESTINATION,
      queue: fixture.queue,
      state: fixture.state,
    };
    const parent = await spawnChildAgent(testApp(), {
      ...args,
      parentThreadId: rootId,
      idempotencyKey: "tree-depth-parent",
    });
    const sibling = await spawnChildAgent(testApp(), {
      ...args,
      parentThreadId: rootId,
      idempotencyKey: "tree-depth-sibling",
    });
    const grandchild = await spawnChildAgent(testApp(), {
      ...args,
      parentThreadId: parent.childThreadId,
      idempotencyKey: "tree-depth-grandchild",
    });
    for (const child of [parent, sibling, grandchild]) {
      fixture.queue.takeMessageFor(child.childThreadId);
    }
    await setStatus([grandchild.childThreadId], "needs_input");

    await expect(fixture.feedTree(rootId)).resolves.toMatchObject({
      treeState: "needs_input",
    });
    await expect(fixture.tree(parent.childThreadId)).resolves.toEqual({
      treeState: "needs_input",
      watching: false,
    });
    await expect(fixture.tree(sibling.childThreadId)).resolves.toEqual({
      treeState: "working",
      watching: false,
    });
    await expect(fixture.feedTree(otherRootId)).resolves.toEqual(IDLE);
  });

  it("gives each Thread in the feed its own roll-up", async () => {
    const fixture = await createStatusFixture(testApp());
    const rootId = await recordSlackRoot(
      fixture.threadStore,
      "1700000000.000470",
    );
    for (const childThreadId of ["agent:feed-ask", "agent:feed-done"]) {
      await fixture.threadStore.createChild({
        childThreadId,
        kind: "thread",
        parentThreadId: rootId,
      });
    }
    await setStatus(["agent:feed-ask"], "needs_input");
    await setStatus(["agent:feed-done"], "done");

    const row = await fixture.feedRow(rootId);
    expect(
      Object.fromEntries(
        (row?.threads ?? []).map((thread) => [
          thread.threadId,
          { treeState: thread.treeState, watching: thread.watching },
        ]),
      ),
    ).toEqual({
      "agent:feed-ask": { treeState: "needs_input", watching: false },
      "agent:feed-done": { treeState: "done", watching: false },
    });
  });

  it("watches while a pending Timer alone waits, until it ends", async () => {
    const fixture = await createStatusFixture(testApp());
    const threadId = await recordSlackRoot(
      fixture.threadStore,
      "1700000000.000500",
    );
    const childThreadId = "agent:tree-timer-child";
    await fixture.threadStore.createChild({
      childThreadId,
      kind: "task",
      parentThreadId: threadId,
      title: "Check the deployment later",
    });
    const timer = await createTimerWatch(testApp(), {
      afterMs: 600_000,
      threadId: childThreadId,
      intent: "Check the deployment.",
      toolCallId: "tree-timer",
    });
    const watching = { treeState: "idle", watching: true };
    await expect(fixture.tree(threadId)).resolves.toEqual(watching);
    await expect(fixture.feedTree(threadId)).resolves.toEqual(watching);
    await expect(fixture.tree(childThreadId)).resolves.toEqual(watching);

    await cancelWatch(testApp(), {
      threadId: childThreadId,
      id: timer.id,
    });
    await expect(fixture.tree(threadId)).resolves.toEqual(IDLE);

    await watchDeployment(testApp(), threadId);
    await expect(fixture.tree(threadId)).resolves.toEqual(watching);
    const stopped = await fixture.request(`${detailPath(threadId)}/stop`, {
      method: "POST",
    });
    expect(stopped.status).toBe(200);
    await expect(fixture.status(threadId)).resolves.toBe("stopped");
    await expect(fixture.tree(threadId)).resolves.toMatchObject({
      watching: false,
    });
  });

  it("skips archived children and their descendants", async () => {
    const fixture = await createStatusFixture(testApp());
    const threadId = await recordSlackRoot(
      fixture.threadStore,
      "1700000000.000550",
    );
    const childThreadId = "agent:tree-archived-child";
    const grandchildThreadId = "agent:tree-archived-grandchild";
    await fixture.threadStore.createChild({
      childThreadId,
      kind: "thread",
      parentThreadId: threadId,
    });
    await fixture.threadStore.createChild({
      childThreadId: grandchildThreadId,
      kind: "task",
      parentThreadId: childThreadId,
    });
    await setStatus([threadId, childThreadId], "done");
    await setStatus([grandchildThreadId], "needs_input");
    await watchDeployment(testApp(), childThreadId);
    await expect(fixture.tree(threadId)).resolves.toEqual({
      treeState: "needs_input",
      watching: true,
    });

    const [child] = await testApp()
      .sql.db()
      .select({ lastActivityAt: juniorThreads.lastActivityAt })
      .from(juniorThreads)
      .where(eq(juniorThreads.threadId, childThreadId));
    await expect(
      setThreadArchive(testApp(), {
        applyToChildren: true,
        archived: true,
        threadId: childThreadId,
        lastSeenAt: child!.lastActivityAt.toISOString(),
      }),
    ).resolves.toMatchObject({ status: "archived" });
    const done = { treeState: "done", watching: false };
    await expect(fixture.tree(threadId)).resolves.toEqual(done);
    await expect(fixture.feedTree(threadId)).resolves.toEqual(done);
    await expect(fixture.tree(childThreadId)).resolves.toEqual({
      treeState: "done",
      watching: true,
    });
  });

  it("reads the roll-up of a feed page and a detail in one statement", async () => {
    const fixture = await createStatusFixture(testApp());
    const threadId = await recordSlackRoot(
      fixture.threadStore,
      "1700000000.000600",
    );
    await recordSlackRoot(fixture.threadStore, "1700000000.000700");
    const addChildren = async (childIds: string[]) => {
      for (const childThreadId of childIds) {
        await fixture.threadStore.createChild({
          childThreadId,
          kind: "task",
          parentThreadId: threadId,
        });
      }
    };
    const expectBudget = async (tree: {
      treeState: string;
      watching: boolean;
    }) => {
      const feed = await expectSqlBudget(
        () => fixture.request("/api/threads"),
        { statements: 17, serialRounds: 3 },
      );
      const row = threadFeedSchema
        .parse(await feed.json())
        .threads.find((row) => row.threadId === threadId);
      expect({ treeState: row?.treeState, watching: row?.watching }).toEqual(
        tree,
      );
      const detail = await expectSqlBudget(
        () => fixture.request(detailPath(threadId)),
        { statements: 19, serialRounds: 5 },
      );
      const report = threadDetailReportSchema.parse(await detail.json());
      expect({
        treeState: report.treeState,
        watching: report.watching,
      }).toEqual(tree);
    };

    await addChildren(["agent:tree-budget-a"]);
    await watchDeployment(testApp(), "agent:tree-budget-a");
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
    const fixture = await createEngineFixture({ engine: "core" });
    fixture.model.reply({
      text: "",
      error: { status: 400, message: "MODEL-REFUSED" },
    });
    const postJson = (path: string, body: unknown) =>
      fixture.webRequest(path, {
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
    const space = spaceSchema.parse(
      await (await postJson("/api/spaces", { name: "Release" })).json(),
    );
    const spaceTreeState = async () =>
      spaceListSchema
        .parse(await (await fixture.webRequest("/api/spaces", {})).json())
        .spaces.find((listed) => listed.id === space.id)?.treeState;
    await fixture.drain();
    await expect(spaceTreeState()).resolves.toBe("idle");

    let threadId = "";
    await fixture.together(async () => {
      ({ threadId } = acceptedThreadMessageSchema.parse(
        await (
          await postJson("/api/threads", {
            idempotencyKey: "space-roll-up",
            message: "Check the release.",
            spaceId: space.id,
          })
        ).json(),
      ));
      await expect(spaceTreeState()).resolves.toBe("working");
    });
    await fixture.drain();
    await expect(spaceTreeState()).resolves.toBe("failed");

    const { lastSeenAt } = threadDetailReportSchema.parse(
      await (
        await fixture.webRequest(
          `/api/threads/${encodeURIComponent(threadId)}`,
          {},
        )
      ).json(),
    );
    const archived = await postJson("/api/threads/archive", {
      threads: [{ threadId, lastSeenAt }],
    });
    expect(archived.status).toBe(200);
    await expect(spaceTreeState()).resolves.not.toBe("failed");
  });
});
