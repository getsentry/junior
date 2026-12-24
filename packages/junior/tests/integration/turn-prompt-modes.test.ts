import type { Source } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import type { ThreadKind } from "@/records/thread-values";
import { juniorThreads } from "@/db/schema";
import { buildTurnPromptLayouts } from "@/turn-steps/prompt";
import { readTurnThread } from "@/turn-records/turn-behavior";
import {
  expectLayoutPrompt,
  modelCalls,
  setModelReplies,
  systemBlocksOf,
  systemPromptOf,
  type ModelCall,
} from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import { createTurnHarness, type TurnHarness } from "../fixtures/turn-harness";
import { useAppContext } from "../fixtures/app-context";
import { useLogRecords } from "../fixtures/logging";

const testApp = useAppContext();
const records = useLogRecords();

let harness: TurnHarness;

afterEach(() => harness?.close());

const AUTOMATION_RUN = {
  source: { kind: "scheduled_automation" },
  actor: { platform: "system", name: "automation" },
} as const;

const parentMessage = (parentThreadId: string) =>
  ({
    source: {
      kind: "parent_message",
      parentThreadId,
    } satisfies Source,
    actor: { platform: "system", name: "parent" },
  }) as const;

async function harnessOf(kind: ThreadKind | null) {
  harness = await createTurnHarness(testApp());
  await setKind(kind);
}

async function childHarnessOf(kind: ThreadKind | null) {
  harness = await createTurnHarness(testApp());
  const parent = await harness.addParent();
  await setKind(kind);
  return parent;
}

async function setKind(kind: ThreadKind | null) {
  await harness.engineCtx.executor
    .db()
    .update(juniorThreads)
    .set({ kind })
    .where(eq(juniorThreads.threadId, harness.threadId));
}

async function layouts() {
  return await buildTurnPromptLayouts(
    { executor: harness.engineCtx.executor, app: testApp() },
    testApp().config.bot,
  );
}

async function runTurn(input: Parameters<TurnHarness["send"]>[0]) {
  await setModelReplies([
    createAssistantMessage({ type: "text", text: "Done." }),
  ]);
  await harness.send(input);
  await harness.runUntilIdle();
  return (await modelCalls()).at(-1);
}

function turnInputOf(call: ModelCall | undefined): string | undefined {
  const text = JSON.stringify(call?.messages ?? []);
  return /<turn-input>\\n(.*?)\\n<\/turn-input>/.exec(text)?.[1];
}

describe("the Prompt mode of core Turns", () => {
  it("gives a gated Automation run main's automation system prompt", async () => {
    await harnessOf("automation");
    const { slack } = await layouts();

    const call = await runTurn({ text: "Post the digest.", ...AUTOMATION_RUN });

    expectLayoutPrompt(call, slack.automation);
    expect(systemPromptOf(call)).toContain("<automation-run");
    expect(turnInputOf(call)).toBe(
      "The automation sent the input of this Turn.",
    );
  });

  it("gives a person's Turn in an Automation Conversation the same system prompt", async () => {
    await harnessOf("automation");
    const { slack } = await layouts();

    const call = await runTurn({ text: "Why did it post that?" });

    expectLayoutPrompt(call, slack.automation);
    expect(turnInputOf(call)).toBe("A person sent the input of this Turn.");
  });

  it("gives an agent's Turn in a child Thread main's thread system prompt", async () => {
    const parent = await childHarnessOf("thread");
    const { slack } = await layouts();

    const call = await runTurn({ text: "Check CI.", ...parentMessage(parent) });

    expectLayoutPrompt(call, slack.thread);
    expect(turnInputOf(call)).toBe("An agent sent the input of this Turn.");
  });

  it("gives a Task's Turn main's local child agent system prompt", async () => {
    const parent = await childHarnessOf("task");
    const { local } = await layouts();

    const call = await runTurn({
      text: "Find the owner.",
      ...parentMessage(parent),
    });

    expectLayoutPrompt(call, local.child_agent);
    expect(turnInputOf(call)).toBeUndefined();
  });

  it("gives a child Conversation with no kind main's local child agent system prompt", async () => {
    const parent = await childHarnessOf(null);
    const { local } = await layouts();

    const call = await runTurn({
      text: "Find the owner.",
      ...parentMessage(parent),
    });

    expectLayoutPrompt(call, local.child_agent);
    expect(turnInputOf(call)).toBeUndefined();
  });

  it("gives a Lead's Turn main's lead system prompt", async () => {
    await harnessOf("lead");
    const { slack } = await layouts();

    const call = await runTurn({ text: "Plan the cutover." });

    expectLayoutPrompt(call, slack.lead);
  });

  it("gives a Task, a child Thread, and a root Conversation the same first system block", async () => {
    const task = await childHarnessOf("task");
    const taskCall = await runTurn({
      text: "Find the owner.",
      ...parentMessage(task),
    });
    await harness.close();
    const thread = await childHarnessOf("thread");
    const threadCall = await runTurn({
      text: "Check CI.",
      ...parentMessage(thread),
    });
    await harness.close();
    await harnessOf("thread");
    const rootCall = await runTurn({ text: "How many Turns?" });

    const [taskShared, taskThread] = systemBlocksOf(taskCall);
    const [threadShared, threadThread] = systemBlocksOf(threadCall);
    const [rootShared, rootThread] = systemBlocksOf(rootCall);
    expect(threadShared).toBe(taskShared);
    expect(rootShared).toBe(taskShared);
    expect(new Set([taskThread, threadThread, rootThread]).size).toBe(3);
  });

  it("gives a local CLI Turn on a root Conversation main's runtime Turn behavior", async () => {
    await harnessOf("thread");

    const { behavior } = await readTurnThread(
      harness.engineCtx,
      { threadId: harness.threadId },
      {
        source: {
          kind: "local",
          visibility: "private",
          threadId: harness.threadId,
        },
      },
    );

    expect(behavior.promptMode).toBe("conversation");
    expect(behavior).toMatchObject({
      relatedThreads: false,
      tools: { settings: false },
    });
  });

  it("keeps a root Conversation's system prompt, with no turn input", async () => {
    await harnessOf("thread");
    const { slack } = await layouts();

    const call = await runTurn({ text: "How many Turns?" });

    expectLayoutPrompt(call, slack.conversation);
    expect(turnInputOf(call)).toBeUndefined();
  });

  it("reads the deployment's files once for the layouts of every Prompt mode", async () => {
    harness = await createTurnHarness(testApp());
    const before = records.length;

    await layouts();

    expect(
      records
        .slice(before)
        .filter((record) => record.eventName === "soul.load.defaulted"),
    ).toHaveLength(1);
  });
});
