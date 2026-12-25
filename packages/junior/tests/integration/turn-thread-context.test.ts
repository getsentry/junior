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

function threadContextBlocks(call: ModelCall | undefined): string[] {
  return (call?.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => message.parts.map((part) => part.text ?? "").join(""))
    .filter((text) => text.startsWith("<thread-context "));
}

async function threadReply(text: string, ts: string) {
  const { channelId, threadTs } = harness.location;
  await saveSkippedSlackMessage(testApp(), {
    threadId: harness.threadId,
    message: createTestMessage({
      id: ts,
      text,
      slackThreadId: `slack:${channelId}:${threadTs}`,
      author: { userId: "UOTHER", userName: "other", fullName: "Other Person" },
      raw: { channel: channelId, ts, thread_ts: threadTs },
    }),
    skippedReason: "passive_disabled:passive-routing",
  });
}

describe("the thread context of a core Turn", () => {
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
      tools: async () => {
        if (!joined) {
          joined = true;
          await harness.send({ text: "Also check staging." });
        }
        return {
          definitions: [],
          onSilentEnd: () => Promise.resolve([]),
          beforeRequest: () => Promise.resolve(),
          afterReply: () => Promise.resolve([]),
          close: () => {},
        };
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
});
