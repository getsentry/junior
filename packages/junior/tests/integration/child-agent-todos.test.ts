import { afterEach, describe, expect, it, vi } from "vitest";
import { changeTodos, listTodos } from "@/chat/todos/store";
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
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

describe("To-dos of child agents", () => {
  afterEach(async () => {
    vi.useRealTimers();
  });

  async function spawnChild(
    harness: Harness,
    idempotencyKey: string,
    input: Partial<Parameters<typeof startChildAgent>[1]> = {},
  ) {
    return await startChildAgent(testApp(), {
      actor: slackSpawnInput.actor,
      conversationStore: harness.conversationStore,
      idempotencyKey,
      parentConversationId: slackParentConversationId,
      queue: harness.queue,
      state: harness.state,
      ...input,
    });
  }

  it("keeps the parent's To-do of a Thread open after a person's Turn there", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const harness = await createHarness(testApp());
    try {
      const childId = await spawnChild(harness, "parent-turn:call-1", {
        kind: "thread",
      });
      // The Thread takes its task quietly, so its parent gets nothing.
      harness.onRun((run) => finishRun(testApp(), run));
      await harness.drain(childId);
      vi.setSystemTime(Date.now() + 1_000);
      await changeTodos(testApp(), testApp().sql, {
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
      await sendPersonMessage(testApp(), harness, childId, "person-1");
      harness.onRun(
        async (run) =>
          await finishRun(
            testApp(),
            run,
            { reply: { text: "It is green.", toolCallId: "reply-1" } },
            "It is green.",
          ),
      );
      await harness.drain(childId);

      await expect(
        listTodos(testApp(), testApp().sql, slackParentConversationId),
      ).resolves.toEqual([
        expect.objectContaining({ title: "Check the deploy", status: "open" }),
      ]);
    } finally {
      await harness.close();
    }
  });
});
