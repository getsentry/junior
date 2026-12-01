import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { saveSkippedSlackMessage } from "@/chat/ingress/slack-skipped-message";
import { juniorTurns } from "@/db/schema";
import {
  modelCalls,
  setModelReplies,
  type ModelCall,
} from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import { createTestMessage } from "../fixtures/slack-harness";
import {
  createTurnHarness,
  ONE_STEP_LEASE_MS,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { sendCallReply, sendTool } from "../fixtures/turn-engine";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

let harness: TurnHarness;

afterEach(async () => {
  await harness.close();
});

function reply(text: string) {
  return createAssistantMessage({ type: "text", text });
}

// The thread context blocks of a model request, oldest first.
function threadContextBlocks(call: ModelCall | undefined): string[] {
  return (call?.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => message.parts.map((part) => part.text ?? "").join(""))
    .filter((text) => text.startsWith("<thread-context "));
}

// A thread reply with no mention, which Slack intake saves as skipped.
async function threadReply(text: string, ts: string) {
  const { channelId, threadTs } = harness.location;
  await saveSkippedSlackMessage(testApp(), {
    conversationId: harness.conversationId,
    message: createTestMessage({
      id: ts,
      text,
      threadId: `slack:${channelId}:${threadTs}`,
      author: { userId: "UOTHER", userName: "other", fullName: "Other Person" },
      raw: { channel: channelId, ts, thread_ts: threadTs },
    }),
    skippedReason: "passive_disabled:passive-routing",
  });
}

describe("the thread context of a core Turn", () => {
  it("shows the thread's replies with no mention, and each later Turn only the newer ones", async () => {
    harness = await createTurnHarness(testApp());
    await setModelReplies([reply("Looking."), reply("Good.")]);
    await threadReply("The deploy is red again.", "1700000001.000100");

    await harness.send({ text: "What's going on?" });
    await harness.runUntilIdle();
    await threadReply("Rolled back.", "1700000002.000100");
    await harness.send({ text: "And now?" });
    await harness.runUntilIdle();

    const [first, second] = await modelCalls();
    const [firstBlock] = threadContextBlocks(first);
    expect(firstBlock).toContain("The deploy is red again.");
    // The Turn's input is in the prompt as the instruction, not here.
    expect(firstBlock).not.toContain("What's going on?");
    // The second request holds the first Turn's block in its history, then
    // its own block with only the reply after the first Turn's cursor.
    const secondBlock = threadContextBlocks(second).at(-1);
    expect(threadContextBlocks(second)).toHaveLength(2);
    expect(secondBlock).toContain("Rolled back.");
    expect(secondBlock).not.toContain("The deploy is red again.");
    expect(secondBlock).not.toContain("And now?");
  });

  it("is not added again when an input arrives in the running Turn", async () => {
    harness = await createTurnHarness(testApp(), {
      tools: [sendTool([])],
      leaseMs: ONE_STEP_LEASE_MS,
    });
    await setModelReplies([sendCallReply(), reply("Sent.")]);
    await threadReply("The deploy is red again.", "1700000001.000100");
    await harness.send({ text: "Send it." });
    await harness.runWake();
    await threadReply("Rolled back.", "1700000002.000100");
    await harness.send({ text: "Also send it to Sam." });

    await harness.runUntilIdle();

    // As main, the running Turn's history holds its one block.
    const blocks = threadContextBlocks((await modelCalls()).at(-1));
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).not.toContain("Rolled back.");
  });

  it("is added when the Turn's first step closes an earlier Turn's tool calls", async () => {
    harness = await createTurnHarness(testApp(), {
      tools: [sendTool([])],
      leaseMs: ONE_STEP_LEASE_MS,
    });
    await setModelReplies([sendCallReply(), reply("Checked.")]);
    const first = await harness.send({ text: "Send it." });
    await harness.runWake();
    // The Turn fails with its tool call pending, so the next Turn's step 0
    // closes it, and its step 1 reads the input.
    await harness.engineCtx.executor
      .db()
      .update(juniorTurns)
      .set({ state: "failed", endedAt: sql`now()` })
      .where(eq(juniorTurns.id, first.turnId));
    await threadReply("The deploy is red again.", "1700000001.000100");
    await harness.send({ text: "Did it send?" });

    await harness.runUntilIdle();

    const blocks = threadContextBlocks((await modelCalls()).at(-1));
    expect(blocks.at(-1)).toContain("The deploy is red again.");
  });

  it("is added when an input joins the Turn while its first step starts", async () => {
    let joined = false;
    harness = await createTurnHarness(testApp(), {
      // The step reads its unread inputs, then builds its tools. An input
      // that joins the Turn in between is not one of them.
      tools: async () => {
        if (!joined) {
          joined = true;
          await harness.send({ text: "Also check staging." });
        }
        return { definitions: [], close: () => {} };
      },
    });
    await setModelReplies([reply("Looking."), reply("Staging too.")]);
    await threadReply("The deploy is red again.", "1700000001.000100");
    await harness.send({ text: "What's going on?" });

    await harness.runUntilIdle();

    const [first] = await modelCalls();
    expect(threadContextBlocks(first)).toEqual([
      expect.stringContaining("The deploy is red again."),
    ]);
  });

  it("adds no thread context when the thread has no other reply", async () => {
    harness = await createTurnHarness(testApp());
    await setModelReplies([reply("Three.")]);

    await harness.send({ text: "How many Turns?" });
    await harness.runUntilIdle();

    const [call] = await modelCalls();
    expect(threadContextBlocks(call)).toEqual([]);
  });
});
