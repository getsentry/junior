import { afterEach, describe, expect, it, vi } from "vitest";
import { setThreadArchive } from "@/threads/archive";
import {
  MAX_ACTIVE_CHILD_AGENTS,
  messageChildAgent,
} from "@/chat/child-agents/create";
import { ChildAgentLimitError } from "@/chat/child-agents/errors";
import { bindSpawnAgent } from "@/chat/child-agents/spawn";
import { stopChildAgent } from "@/chat/child-agents/stop";
import { getThreadStoppedAtMs } from "@/threads/stop-state";
import { getThreadWorkState } from "@/chat/task-execution/store";
import { createArchiveAgentTool } from "@/chat/tools/runtime/archive-agent";
import { createListAgentsTool } from "@/chat/tools/runtime/list-agents";
import { createStartAgentTool } from "@/chat/tools/runtime/start-agent";
import {
  abortableAgentRunner,
  loadTurnEvents,
  slackSpawnInput,
  slackParentThreadId,
} from "../fixtures/child-agents";
import { startChildAgent } from "../fixtures/child-agent-start";
import {
  createHarness,
  finishRun,
  sendPersonMessage,
  slackParentRun,
  startThread,
  type Harness,
} from "../fixtures/thread-input";
import { mockTitleModel } from "../fixtures/title-model";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const parentRun = slackParentRun();

async function finishTask(harness: Harness, conversationId: string) {
  harness.onRun((run) => finishRun(testApp(), run));
  await harness.drain(conversationId);
  harness.onRun(undefined);
}

async function spawnChild(
  harness: Harness,
  idempotencyKey: string,
  kind: "task" | "thread",
  parentConversationId = slackParentThreadId,
) {
  return await startChildAgent(testApp(), {
    actor: slackSpawnInput.actor,
    conversationStore: harness.conversationStore,
    idempotencyKey,
    kind,
    parentConversationId,
    queue: harness.queue,
    state: harness.state,
  });
}

async function createIdleChild(
  harness: Harness,
  idempotencyKey: string,
  kind: "task" | "thread",
  options: {
    parentConversationId?: string;
    withOpenWork?: (childConversationId: string) => Promise<unknown>;
  } = {},
) {
  const childConversationId = await spawnChild(
    harness,
    idempotencyKey,
    kind,
    options.parentConversationId,
  );
  await options.withOpenWork?.(childConversationId);
  await finishTask(harness, childConversationId);
  return childConversationId;
}

async function messageChild(
  harness: Harness,
  childConversationId: string,
  idempotencyKey: string,
) {
  return await messageChildAgent(
    testApp(),
    {
      actor: slackSpawnInput.actor,
      childConversationId,
      idempotencyKey,
      input: "Check it again.",
      parentConversationId: slackParentThreadId,
      parentToolCallId: idempotencyKey,
      parentTurnId: idempotencyKey,
    },
    { queue: harness.queue, state: harness.state },
  );
}

async function archiveAgent(
  conversationId: string,
  childConversationId: string,
  options: { apply_to_children?: boolean } = {},
) {
  const tool = createArchiveAgentTool(testApp(), conversationId);
  return await tool.execute!(
    tool.prepareArguments({
      conversation_id: childConversationId,
      ...options,
    }),
    {},
  );
}

async function archivedAtMs(harness: Harness, conversationId: string) {
  return (await harness.conversationStore.get({ conversationId }))
    ?.archivedAtMs;
}

async function expectStopped(harness: Harness, conversationIds: string[]) {
  const runCount = harness.runs.length;
  for (const conversationId of conversationIds) {
    await expect(
      getThreadStoppedAtMs(testApp(), conversationId),
    ).resolves.toBeDefined();
    await harness.drain(conversationId);
  }
  expect(harness.runs).toHaveLength(runCount);
}

describe("Thread spawn and archive", () => {
  afterEach(async () => {
    vi.useRealTimers();
  });

  it("spawns a Thread when the parent asks for one and a Task by default", async () => {
    const harness = await createHarness(testApp());
    let titleRequests = 0;
    mockTitleModel("Generated rollout title", {
      onRequest: () => {
        titleRequests++;
      },
    });
    try {
      const tool = createStartAgentTool(
        testApp(),
        parentRun.conversationId,
        bindSpawnAgent(testApp(), parentRun, {
          maxAgentDepth: testApp().config.bot.maxAgentDepth,
          conversationStore: harness.conversationStore,
          queue: harness.queue,
          state: harness.state,
        })!,
        {
          cost: { owner: "none" },
          modelId: testApp().config.bot.fastModelId,
        },
      );
      const thread = await tool.execute!(
        tool.prepareArguments({
          kind: "thread",
          task: "Own the rollout plan.",
          title: "Rollout plan",
        }),
        { toolCallId: "call-thread" },
      );
      const task = await tool.execute!(
        tool.prepareArguments({
          kind: null,
          task: "Check the failing test.",
          title: "Failing test",
        }),
        { toolCallId: "call-task" },
      );

      await expect(
        harness.conversationStore.get({
          conversationId: thread.conversation_id,
        }),
      ).resolves.toMatchObject({
        kind: "thread",
        parentConversationId: slackParentThreadId,
        title: "Rollout plan",
      });
      await expect(
        harness.conversationStore.get({
          conversationId: task.conversation_id,
        }),
      ).resolves.toMatchObject({ kind: "task", title: "Failing test" });
      expect(titleRequests).toBe(0);

      const untitled = await tool.execute!(
        tool.prepareArguments({
          kind: "thread",
          task: "Own the rollout follow-ups.",
        }),
        { toolCallId: "call-untitled-thread" },
      );
      expect(titleRequests).toBe(1);
      await expect(
        harness.conversationStore.get({
          conversationId: untitled.conversation_id,
        }),
      ).resolves.toMatchObject({
        kind: "thread",
        title: "Generated rollout title",
      });
      await expect(
        tool.execute!(
          tool.prepareArguments({
            kind: null,
            task: "Own the rollout plan.",
            title: "Rollout plan",
          }),
          { toolCallId: "call-thread" },
        ),
      ).rejects.toThrow("idempotency key was reused with different input");
    } finally {
      await harness.close();
    }
  });

  it("counts a Thread toward the cap only while it has open work", async () => {
    const harness = await createHarness(testApp());
    try {
      await createIdleChild(harness, "idle-task", "task");
      const idleThread = await createIdleChild(
        harness,
        "idle-thread",
        "thread",
      );
      const busy: string[] = [];
      for (let index = 0; index < MAX_ACTIVE_CHILD_AGENTS; index++) {
        busy.push(await spawnChild(harness, `busy-thread-${index}`, "thread"));
      }

      await expect(
        spawnChild(harness, "one-too-many", "task"),
      ).rejects.toBeInstanceOf(ChildAgentLimitError);
      await expect(
        messageChild(harness, idleThread, "more-for-idle-thread"),
      ).rejects.toBeInstanceOf(ChildAgentLimitError);
      await expect(
        messageChild(harness, busy[0]!, "more-for-busy-thread"),
      ).resolves.toEqual({ delivery: "queued" });

      await finishTask(harness, busy[1]!);
      await expect(
        spawnChild(harness, "after-finish", "task"),
      ).resolves.toEqual(expect.any(String));
    } finally {
      await harness.close();
    }
  });

  it("archives a child agent of this conversation, and stops it while it works", async () => {
    const harness = await createHarness(testApp());
    try {
      const task = await createIdleChild(harness, "task", "task");
      await expect(
        archiveAgent(slackParentThreadId, task),
      ).resolves.toMatchObject({ conversation_id: task });

      const idleThread = await createIdleChild(harness, "idle", "thread");
      await expect(
        sendPersonMessage(testApp(), harness, idleThread, "person-1"),
      ).resolves.toMatchObject({ status: "accepted" });
      await harness.drain(idleThread);
      await expect(
        archiveAgent(slackParentThreadId, idleThread),
      ).resolves.toMatchObject({ conversation_id: idleThread });

      const thread = await startThread(testApp(), harness, "thread-spawn");
      const nestedThread = await spawnChild(
        harness,
        "nested-thread",
        "thread",
        thread,
      );
      await expect(
        archiveAgent(slackParentThreadId, nestedThread),
      ).rejects.toMatchObject({
        name: "ToolInputError",
        message: expect.stringContaining("is not a child agent"),
      });
      const listed = await createListAgentsTool(testApp(), {
        conversationId: slackParentThreadId,
      }).execute!({}, {});
      expect(listed.agents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ conversation_id: thread, kind: "thread" }),
          expect.objectContaining({ conversation_id: task, kind: "task" }),
        ]),
      );

      await expect(
        sendPersonMessage(testApp(), harness, thread, "person-2"),
      ).resolves.toMatchObject({ status: "accepted" });
      const archived = await archiveAgent(slackParentThreadId, thread, {
        apply_to_children: true,
      });
      const atMs = Date.parse(archived.archived_at);
      await expect(archivedAtMs(harness, thread)).resolves.toBe(atMs);
      await expect(archivedAtMs(harness, nestedThread)).resolves.toBe(atMs);
      await expectStopped(harness, [thread, nestedThread]);
    } finally {
      await harness.close();
    }
  });

  it("archives a Thread with its children only when asked to", async () => {
    const harness = await createHarness(testApp());
    try {
      let child = "";
      const thread = await createIdleChild(harness, "thread", "thread", {
        withOpenWork: async (parentConversationId) => {
          child = await spawnChild(
            harness,
            "thread-child",
            "task",
            parentConversationId,
          );
        },
      });

      await expect(
        archiveAgent(slackParentThreadId, thread),
      ).rejects.toMatchObject({
        name: "ToolInputError",
        message: expect.stringContaining("Pass apply_to_children"),
      });
      await expect(archivedAtMs(harness, thread)).resolves.toBeUndefined();

      const runner = abortableAgentRunner();
      harness.onRun(runner.agentRunner.run);
      const processing = harness.processUntilRun(child);
      await runner.started();
      const archived = await archiveAgent(slackParentThreadId, thread, {
        apply_to_children: true,
      });
      const atMs = Date.parse(archived.archived_at);
      await expect(archivedAtMs(harness, thread)).resolves.toBe(atMs);
      await expect(archivedAtMs(harness, child)).resolves.toBe(atMs);
      await expect(
        getThreadStoppedAtMs(testApp(), child),
      ).resolves.toBeDefined();
      await processing;
      harness.onRun(undefined);
      await expect(loadTurnEvents(testApp(), child)).resolves.toContainEqual(
        expect.objectContaining({
          data: expect.objectContaining({
            outcome: "cancelled",
            turnId: runner.runs[0]!.turnId,
            type: "turn_completed",
          }),
        }),
      );
      await expect(
        getThreadWorkState({
          conversationId: thread,
          state: harness.state,
        }),
      ).resolves.toMatchObject({ messages: [] });
      await expectStopped(harness, [child]);
      await expect(archiveAgent(slackParentThreadId, thread)).resolves.toEqual(
        archived,
      );
    } finally {
      await harness.close();
    }
  });

  it("keeps a person's message that a child gets after its archive", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const harness = await createHarness(testApp());
    try {
      const thread = await createIdleChild(harness, "late-message", "thread");
      const archived = await setThreadArchive(testApp(), {
        applyToChildren: false,
        archived: true,
        conversationId: thread,
      });
      if (archived.status !== "archived") throw new Error(archived.status);
      vi.setSystemTime(Date.now() + 1_000);
      await expect(
        sendPersonMessage(testApp(), harness, thread, "after-archive"),
      ).resolves.toMatchObject({ status: "accepted" });
      await stopChildAgent(testApp(), {
        childConversationId: thread,
        parentConversationId: slackParentThreadId,
        state: harness.state,
        sentAtMs: Date.parse(archived.archivedAt),
      });

      const runCount = harness.runs.length;
      harness.onRun((run) => finishRun(testApp(), run));
      await harness.drain(thread);
      harness.onRun(undefined);
      expect(harness.runs.slice(runCount)).toEqual([
        expect.objectContaining({
          conversationId: thread,
          instruction: expect.objectContaining({ text: "What did you find?" }),
        }),
      ]);
    } finally {
      await harness.close();
    }
  });
});
