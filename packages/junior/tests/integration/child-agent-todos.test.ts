import { getAppContext } from "@/app/context";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setConversationArchive } from "@/api/conversations/archive";
import { changeTodos, listTodos } from "@/chat/todos/store";
import { juniorConversations } from "@/db/schema";
import {
  slackSpawnInput,
  slackParentConversationId,
} from "../fixtures/child-agents";
import { startChildAgent } from "../fixtures/child-agent-start";
import {
  createHarness,
  finishRun,
  sendPersonMessage,
  type Harness,
} from "../fixtures/thread-input";

describe("To-dos of child agents", () => {
  afterEach(async () => {
    vi.useRealTimers();
  });

  async function spawnChild(
    harness: Harness,
    idempotencyKey: string,
    input: Partial<Parameters<typeof startChildAgent>[1]> = {},
  ) {
    return await startChildAgent(getAppContext(), {
      actor: slackSpawnInput.actor,
      conversationStore: harness.conversationStore,
      idempotencyKey,
      parentConversationId: slackParentConversationId,
      queue: harness.queue,
      state: harness.state,
      ...input,
    });
  }

  async function archiveChild(childId: string) {
    const [child] = await getAppContext()
      .sql.db()
      .select({ lastActivityAt: juniorConversations.lastActivityAt })
      .from(juniorConversations)
      .where(eq(juniorConversations.conversationId, childId));
    await expect(
      setConversationArchive(getAppContext(), {
        applyToChildren: false,
        archived: true,
        conversationId: childId,
        lastSeenAt: child!.lastActivityAt.toISOString(),
      }),
    ).resolves.toMatchObject({ status: "archived" });
  }

  it("keeps a child's To-dos open after its reply, and closes them once it is archived", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const harness = await createHarness(getAppContext());
    try {
      const childId = await spawnChild(harness, "parent-turn:call-1");
      const assignTodo = async (title: string) => {
        vi.setSystemTime(Date.now() + 1_000);
        await changeTodos(getAppContext(), getAppContext().sql, {
          change: {
            add: [
              { assignee: { conversationId: childId }, status: "open", title },
            ],
            remove: [],
            update: [],
          },
          conversationId: slackParentConversationId,
          nowMs: Date.now(),
        });
      };
      const readTodos = async () =>
        (
          await listTodos(
            getAppContext(),
            getAppContext().sql,
            slackParentConversationId,
          )
        ).map((todo) => [
          todo.title,
          todo.status,
          todo.changedByAgent?.conversationId,
        ]);
      await assignTodo("Check the deploy");
      // The child still has its task, so the To-do stays open.
      await expect(readTodos()).resolves.toEqual([
        ["Check the deploy", "open", undefined],
      ]);
      vi.setSystemTime(Date.now() + 1_000);
      harness.onRun(
        async (run) =>
          await finishRun(
            getAppContext(),
            run,
            { finalText: "Deploy is green." },
            "Deploy is green.",
          ),
      );
      await harness.drain(childId);
      // A done reply does not end the child's work.
      await expect(readTodos()).resolves.toEqual([
        ["Check the deploy", "open", undefined],
      ]);
      vi.setSystemTime(Date.now() + 1_000);
      await archiveChild(childId);
      // A To-do given to the child after its archive stays open.
      await assignTodo("Watch the canary");

      const expected = [
        ["Check the deploy", "done", childId],
        ["Watch the canary", "open", undefined],
      ];
      await expect(readTodos()).resolves.toEqual(expected);
      await expect(readTodos()).resolves.toEqual(expected);
    } finally {
      await harness.close();
    }
  });

  it("keeps the parent's To-do of a Thread open after a person's Turn there", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const harness = await createHarness(getAppContext());
    try {
      const childId = await spawnChild(harness, "parent-turn:call-1", {
        kind: "thread",
      });
      // The Thread takes its task quietly, so its parent gets nothing.
      harness.onRun((run) => finishRun(getAppContext(), run));
      await harness.drain(childId);
      vi.setSystemTime(Date.now() + 1_000);
      await changeTodos(getAppContext(), getAppContext().sql, {
        change: {
          add: [
            {
              assignee: { conversationId: childId },
              status: "open",
              title: "Check the deploy",
            },
          ],
          remove: [],
          update: [],
        },
        conversationId: slackParentConversationId,
        nowMs: Date.now(),
      });

      // A person's Turn in the Thread also reports to the parent, which
      // leaves the To-do open.
      vi.setSystemTime(Date.now() + 1_000);
      await sendPersonMessage(getAppContext(), harness, childId, "person-1");
      harness.onRun(
        async (run) =>
          await finishRun(
            getAppContext(),
            run,
            { reply: { text: "It is green.", toolCallId: "reply-1" } },
            "It is green.",
          ),
      );
      await harness.drain(childId);

      await expect(
        listTodos(
          getAppContext(),
          getAppContext().sql,
          slackParentConversationId,
        ),
      ).resolves.toEqual([
        expect.objectContaining({ title: "Check the deploy", status: "open" }),
      ]);
    } finally {
      await harness.close();
    }
  });
});
