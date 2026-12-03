import type { StateAdapter } from "chat";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readParentMessage } from "@/chat/child-agents/parent-message-input";
import { resultAuthorId } from "@/chat/child-agents/sender-actors";
import { loadTurnConversationNotes } from "@/chat/conversations/notes";
import { stopConversation } from "@/chat/conversations/stop";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import {
  getConversationWorkState,
  startConversationWork,
} from "@/chat/task-execution/store";
import { changeTodos, listTodos } from "@/chat/todos/store";
import { slackParentConversationId } from "../fixtures/child-agents";
import { mailboxTexts, message, spawn } from "../fixtures/parent-agent-tools";
import { readProxyProperty } from "../fixtures/proxy-property";
import {
  commitRunInput,
  createHarness,
  finishRun,
  sendPersonMessage,
  type Harness,
} from "../fixtures/thread-input";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

describe("a person's stop of a child agent", () => {
  afterEach(async () => {
    vi.useRealTimers();
  });

  it.each([
    {
      input: "new parent work",
      send: (harness: Harness, threadId: string) =>
        message(testApp(), harness, threadId, "call-2"),
      text: "Check it again.",
    },
    {
      input: "a person's message",
      send: (harness: Harness, threadId: string) =>
        sendPersonMessage(testApp(), harness, threadId, "person-1"),
      text: "What did you find?",
    },
  ])(
    "runs only $input after a person stops a Thread with a waiting task",
    async ({ send, text }) => {
      vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
      const harness = await createHarness(testApp());
      try {
        const threadId = await spawn(testApp(), harness, "call-1", {
          kind: "thread",
        });
        vi.setSystemTime(1_800_000_001_000);
        await stopConversation(testApp(), {
          conversationId: threadId,
          conversationStore: harness.conversationStore,
          queue: harness.queue,
          state: harness.state,
        });

        vi.setSystemTime(1_800_000_002_000);
        await send(harness, threadId);
        harness.onRun((run) => finishRun(testApp(), run));
        await harness.drain(threadId);

        expect(harness.runs).toHaveLength(1);
        expect(harness.runs[0]!.instruction.text).toContain(text);
        expect(harness.runs[0]!.instruction.text).not.toContain(
          "Check the deploy.",
        );
      } finally {
        await harness.close();
      }
    },
  );

  it.each([
    { kind: "task", when: "waits" },
    { kind: "task", when: "runs" },
    { kind: "thread", when: "waits" },
    { kind: "thread", when: "runs" },
  ] as const)(
    "tells the parent once that a person stopped a $kind while it $when",
    async ({ kind, when }) => {
      vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
      const harness = await createHarness(testApp());
      try {
        const taskId = await spawn(testApp(), harness, `call-${kind}`, {
          kind,
        });
        const [parentMessage] = (
          (
            await getConversationWorkState({
              state: testApp().state,
              conversationId: taskId,
            })
          )?.messages ?? []
        ).flatMap((input) => readParentMessage(input) ?? []);
        await changeTodos(testApp(), testApp().sql, {
          change: {
            add: [
              {
                assignee: { conversationId: taskId },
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
        const stopTask = async () => {
          for (const nowMs of [1_800_000_001_000, 1_800_000_002_000]) {
            vi.setSystemTime(nowMs);
            await stopConversation(testApp(), {
              conversationId: taskId,
              conversationStore: harness.conversationStore,
              queue: harness.queue,
              state: harness.state,
            });
          }
        };
        if (when === "waits") {
          await stopTask();
        } else {
          harness.onRun(async (run) => {
            await stopTask();
            return await finishRun(testApp(), run);
          });
          await harness.drain(taskId);
        }
        expect(harness.runs).toHaveLength(when === "runs" ? 1 : 0);

        // The parent runs the result as the agent that gave the work.
        expect(
          (
            await getConversationWorkState({
              state: testApp().state,
              conversationId: slackParentConversationId,
            })
          )?.messages
            .filter((input) => input.input.text.includes('status="stopped"'))
            .map((input) => ({
              authorId: input.input.authorId,
              text: input.input.text,
            })),
        ).toEqual([
          {
            authorId: resultAuthorId(parentMessage!.actor),
            text: expect.stringContaining(`conversation_id="${taskId}"`),
          },
        ]);
        expect(
          (
            await listTodos(testApp(), testApp().sql, slackParentConversationId)
          ).map((todo) => todo.status),
        ).toEqual(["dropped"]);
      } finally {
        await harness.close();
      }
    },
  );

  it("tells the parent once when a person stops a person's Turn in a Thread", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const harness = await createHarness(testApp());
    try {
      const threadId = await spawn(testApp(), harness, "call-person", {
        kind: "thread",
      });
      harness.onRun((run) => finishRun(testApp(), run));
      await harness.drain(threadId);
      vi.setSystemTime(1_800_000_001_000);
      await sendPersonMessage(testApp(), harness, threadId, "person-1");
      harness.onRun(async (run) => {
        // The person's Turn has a saved record with the person's Actor.
        await commitRunInput(testApp(), run);
        vi.setSystemTime(1_800_000_002_000);
        await stopConversation(testApp(), {
          conversationId: threadId,
          conversationStore: harness.conversationStore,
          queue: harness.queue,
          state: harness.state,
        });
        return await finishRun(testApp(), run);
      });
      await harness.drain(threadId);

      expect(harness.runs.at(-1)).toMatchObject({ source: { kind: "web" } });
      // The parent runs the result as the Event system Actor, never as the
      // person.
      expect(
        (
          await getConversationWorkState({
            state: testApp().state,
            conversationId: slackParentConversationId,
          })
        )?.messages
          .filter((message) => message.input.text.includes('status="stopped"'))
          .map((message) => ({
            authorId: message.input.authorId,
            text: message.input.text,
          })),
      ).toEqual([
        {
          authorId: resultAuthorId(EVENT_SYSTEM_ACTOR),
          text: expect.stringContaining(`conversation_id="${threadId}"`),
        },
      ]);
    } finally {
      await harness.close();
    }
  });

  it("shows the parent's next Turn that a person stopped a Task", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const harness = await createHarness(testApp());
    try {
      const taskId = await spawn(testApp(), harness, "call-report");
      vi.setSystemTime(1_800_000_001_000);
      await stopConversation(testApp(), {
        conversationId: taskId,
        conversationStore: harness.conversationStore,
        queue: harness.queue,
        state: harness.state,
      });

      vi.setSystemTime(1_800_000_061_000);
      harness.onRun((run) => finishRun(testApp(), run));
      await harness.processUntilRun(slackParentConversationId);

      const parentRuns = harness.runs.filter(
        (run) => run.conversationId === slackParentConversationId,
      );
      expect(parentRuns).toHaveLength(1);
      expect(parentRuns[0]!.instruction.text).toContain('status="stopped"');
    } finally {
      await harness.close();
    }
  });

  it.each(["task", "thread"] as const)(
    "notes on the parent, with no Turn, that a person stopped an idle %s",
    async (kind) => {
      vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
      const harness = await createHarness();
      try {
        const childId = await spawn(harness, `call-${kind}`, { kind });
        harness.onRun((run) =>
          finishRun(run, { finalText: "Deploy is green." }),
        );
        await harness.drain(childId);
        // The parent reads the child's result, so the child is idle.
        vi.setSystemTime(1_800_000_061_000);
        await harness.processUntilRun(slackParentConversationId);

        // A repeat of the stop adds nothing.
        for (const nowMs of [1_800_000_062_000, 1_800_000_063_000]) {
          vi.setSystemTime(nowMs);
          await stopConversation({
            conversationId: childId,
            conversationStore: harness.conversationStore,
            queue: harness.queue,
            state: harness.state,
          });
        }
        await expect(
          mailboxTexts(harness, slackParentConversationId),
        ).resolves.toEqual([]);

        // The parent's next Turn, for another child's result, shows the stop.
        const otherId = await spawn(harness, "call-other");
        await harness.drain(otherId);
        vi.setSystemTime(1_800_000_200_000);
        await harness.processUntilRun(slackParentConversationId);
        const parentRun = harness.runs.at(-1)!;
        expect(parentRun.conversationId).toBe(slackParentConversationId);
        await expect(
          loadTurnConversationNotes({
            conversationId: slackParentConversationId,
            turnId: parentRun.turnId,
          }),
        ).resolves.toEqual([
          expect.stringMatching(
            new RegExp(
              `^A person stopped your idle ${kind}.* \\(conversation_id ${childId}\\)\\. .*so do not wait on it\\.$`,
            ),
          ),
        ]);
      } finally {
        await harness.close();
      }
    },
  );

  it("tells the parent once that a person stopped a Task when a retry follows a failed report", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const harness = await createHarness(testApp());
    try {
      const taskId = await spawn(testApp(), harness, "call-1");
      // The first stop fails when it appends its report to the parent.
      let failed = false;
      const failingParentMailbox = new Proxy(harness.state, {
        get(target, prop) {
          if (prop === "acquireLock") {
            return async (key: string, ttlMs: number) => {
              if (
                !failed &&
                key ===
                  `junior:conversation:v2:mutation:${slackParentConversationId}`
              ) {
                failed = true;
                throw new Error("The parent mailbox is unavailable.");
              }
              return await target.acquireLock(key, ttlMs);
            };
          }
          const value = readProxyProperty(target, prop);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const stop = (state: StateAdapter) =>
        stopConversation(testApp(), {
          conversationId: taskId,
          conversationStore: harness.conversationStore,
          queue: harness.queue,
          state,
        });
      vi.setSystemTime(1_800_000_001_000);
      await expect(stop(failingParentMailbox)).rejects.toThrow(
        "The parent mailbox is unavailable.",
      );
      vi.setSystemTime(1_800_000_002_000);
      await stop(harness.state);

      expect(
        (await mailboxTexts(harness, slackParentConversationId)).filter(
          (text) => text.includes('status="stopped"'),
        ),
      ).toHaveLength(1);
    } finally {
      await harness.close();
    }
  });

  it("tells the parent once when a worker takes the task between a stop and its redelivery", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const harness = await createHarness(testApp());
    try {
      const taskId = await spawn(testApp(), harness, "call-1");
      // The first delivery reports the stop, then fails before it saves it.
      let reported = false;
      let failed = false;
      const failingAfterReport = new Proxy(harness.state, {
        get(target, prop) {
          if (prop === "acquireLock") {
            return async (key: string, ttlMs: number) => {
              if (
                key ===
                `junior:conversation:v2:mutation:${slackParentConversationId}`
              ) {
                reported = true;
              } else if (
                reported &&
                !failed &&
                key === `junior:conversation:v2:mutation:${taskId}`
              ) {
                failed = true;
                throw new Error("The child mailbox is unavailable.");
              }
              return await target.acquireLock(key, ttlMs);
            };
          }
          const value = readProxyProperty(target, prop);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const stop = (state: StateAdapter) =>
        stopConversation(testApp(), {
          conversationId: taskId,
          conversationStore: harness.conversationStore,
          message: {
            conversationId: taskId,
            createdAtMs: 1_800_000_001_000,
            inboundMessageId: "person-stop",
            source: "web",
          },
          queue: harness.queue,
          state,
        });
      await expect(stop(failingAfterReport)).rejects.toThrow(
        "The child mailbox is unavailable.",
      );
      // A worker takes the waiting task before the stop is redelivered.
      await startConversationWork(testApp(), {
        conversationId: taskId,
        conversationStore: harness.conversationStore,
        state: harness.state,
      });
      await stop(harness.state);

      expect(
        (await mailboxTexts(harness, slackParentConversationId)).filter(
          (text) => text.includes('status="stopped"'),
        ),
      ).toHaveLength(1);
    } finally {
      await harness.close();
    }
  });
});
