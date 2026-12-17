import { afterEach, describe, expect, it, vi } from "vitest";
import { changeTodos, listTodos } from "@/chat/todos/store";
import { slackSpawnInput, slackParentThreadId } from "../fixtures/child-agents";
import { startChildAgent } from "../fixtures/child-agent-start";
import {
  createHarness,
  finishRun,
  sendPersonMessage,
  type Harness,
} from "../fixtures/thread-input";
import { useAppContext } from "../fixtures/app-context";
import { useMainTurnEngine } from "../fixtures/main-turn-engine";

useMainTurnEngine();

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
      threadStore: harness.threadStore,
      idempotencyKey,
      parentThreadId: slackParentThreadId,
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
      harness.onRun((run) => finishRun(testApp(), run));
      await harness.drain(childId);
      vi.setSystemTime(Date.now() + 1_000);
      await changeTodos(testApp(), testApp().sql, {
        change: {
          add: [
            {
              assignee: { threadId: childId },
              status: "open",
              title: "Check the deploy",
            },
          ],
          remove: [],
          update: [],
        },
        threadId: slackParentThreadId,
        nowMs: Date.now(),
      });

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
        listTodos(testApp(), testApp().sql, slackParentThreadId),
      ).resolves.toEqual([
        expect.objectContaining({ title: "Check the deploy", status: "open" }),
      ]);
    } finally {
      await harness.close();
    }
  });
});
