import { afterEach, describe, expect, it, vi } from "vitest";
import { enqueueStarterUpdate } from "@/chat/child-agents/result";
import { readInboundMessageSender } from "@/chat/task-execution/message-sender";
import { getThreadWorkState } from "@/chat/task-execution/store";
import { slackSpawnInput, slackParentThreadId } from "../fixtures/child-agents";
import { startChildAgent } from "../fixtures/child-agent-start";
import {
  createHarness,
  finishRun,
  type Harness,
} from "../fixtures/thread-input";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const actor = slackSpawnInput.actor;

async function spawn(
  harness: Harness,
  idempotencyKey: string,
  parentConversationId = slackParentThreadId,
) {
  return await startChildAgent(testApp(), {
    actor,
    conversationStore: harness.conversationStore,
    idempotencyKey,
    parentConversationId,
    queue: harness.queue,
    state: harness.state,
  });
}

async function finishTask(harness: Harness, conversationId: string) {
  harness.onRun((run) => finishRun(testApp(), run));
  await harness.drain(conversationId);
  harness.onRun(undefined);
}

async function lastMessage(conversationId: string) {
  return (
    await getThreadWorkState({
      state: testApp().state,
      conversationId,
    })
  )?.messages.at(-1);
}

describe("nested child agents", () => {
  afterEach(async () => {
    vi.useRealTimers();
  });

  it("sends each nested child's reply up to its parent as the Actor that started the tree", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const harness = await createHarness(testApp());
    const replyAfterResult = async (conversationId: string, text: string) => {
      vi.setSystemTime(Date.now() + 60_000);
      harness.onRun(
        async (run) => await finishRun(testApp(), run, { finalText: text }),
      );
      await harness.processUntilRun(conversationId);
      harness.onRun(undefined);
      return harness.runs.at(-1)!;
    };
    try {
      const child = await spawn(harness, "nested-child");
      const helper = await spawn(harness, "nested-helper", child);
      const grandHelper = await spawn(harness, "nested-grand-helper", helper);
      for (const conversationId of [child, helper]) {
        await finishTask(harness, conversationId);
      }
      harness.onRun(
        async (run) =>
          await finishRun(testApp(), run, {
            finalText: "Grand helper fact: 42.",
          }),
      );
      await harness.drain(grandHelper);

      const helperRun = await replyAfterResult(helper, "Helper fact: 42.");
      expect(helperRun).toMatchObject({
        actor,
        conversationId: helper,
        disabledFeatures: ["interactive-auth"],
        location: expect.objectContaining({
          provider: "slack",
          channelId: "C123",
        }),
      });
      expect(helperRun.instruction.text).toContain("Grand helper fact: 42.");

      const childRun = await replyAfterResult(child, "Final answer: 42.");
      expect(childRun).toMatchObject({ actor, conversationId: child });
      expect(childRun.instruction.text).toContain("Helper fact: 42.");
      const parentMessages =
        (
          await getThreadWorkState({
            state: testApp().state,
            conversationId: slackParentThreadId,
          })
        )?.messages ?? [];
      expect(parentMessages.map((message) => message.input.text)).toEqual([
        expect.stringMatching(/^<agent-message [^>]*source="child_agent"/),
        expect.stringMatching(
          /^<agent-result [^>]*status="done"[\s\S]*Final answer: 42\./,
        ),
      ]);
    } finally {
      await harness.close();
    }
  });

  it("sends a child's reply as a message while its own child agent works", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const harness = await createHarness(testApp());
    const sendReply = async (
      sender: string,
      parentConversationId: string,
      text: string,
    ) =>
      await enqueueStarterUpdate(testApp(), {
        actor,
        update: { status: "done", text },
        messageKey: text,
        queue: harness.queue,
        sender: { childConversationId: sender, parentConversationId },
        turnId: `turn_${sender}`,
        state: harness.state,
      });
    const lastText = async (conversationId: string) =>
      (await lastMessage(conversationId))?.input.text;
    try {
      const child = await spawn(harness, "talking-child");
      const helper = await spawn(harness, "talking-helper", child);

      await sendReply(child, slackParentThreadId, "Started a helper.");
      expect(await lastText(slackParentThreadId)).toMatch(
        /^<agent-message [^>]*source="child_agent"/,
      );
      const progress = await lastMessage(slackParentThreadId);
      expect(progress && readInboundMessageSender(progress)).toEqual({
        conversationId: child,
        turnId: `turn_${child}`,
      });

      await finishTask(harness, helper);
      await sendReply(helper, child, "CEDAR-9");
      await sendReply(child, slackParentThreadId, "Still waiting.");
      expect(await lastText(slackParentThreadId)).toMatch(/^<agent-message /);

      const done = await spawn(harness, "done-child");
      const doneHelper = await spawn(harness, "done-helper", done);
      await finishTask(harness, doneHelper);
      vi.setSystemTime(Date.now() + 60_000);
      await finishTask(harness, done);
      await sendReply(done, slackParentThreadId, "Final answer.");
      expect(await lastText(slackParentThreadId)).toMatch(
        /^<agent-result [^>]*status="done"/,
      );
    } finally {
      await harness.close();
    }
  });

  it("reports a Task after its helper ends its work", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const harness = await createHarness(testApp());
    const endWith = async (
      conversationId: string,
      answer: Parameters<typeof finishRun>[2],
    ) => {
      harness.onRun(async (run) => await finishRun(testApp(), run, answer));
      await harness.drain(conversationId);
      harness.onRun(undefined);
    };
    const texts = async (conversationId: string) =>
      (
        await getThreadWorkState({
          state: testApp().state,
          conversationId,
        })
      )?.messages.map((message) => message.input.text);
    try {
      const child = await spawn(harness, "quiet-child");
      const helper = await spawn(harness, "quiet-helper", child);
      await endWith(child, { finalText: "Partial findings." });
      await endWith(helper, { finalText: "Helper found nothing." });
      await expect(texts(child)).resolves.toEqual([
        expect.stringMatching(
          /^<agent-result [^>]*status="done">\n[\s\S]*\nHelper found nothing\.\n/,
        ),
      ]);

      vi.setSystemTime(Date.now() + 60_000);
      await endWith(child, { finalText: "The findings stand." });
      await expect(texts(slackParentThreadId)).resolves.toEqual([
        expect.stringMatching(
          /^<agent-message [^>]*>\n[\s\S]*\nPartial findings\.\n/,
        ),
        expect.stringMatching(
          /^<agent-result [^>]*status="done">\n[\s\S]*\nThe findings stand\.\n/,
        ),
      ]);
    } finally {
      await harness.close();
    }
  });
});
