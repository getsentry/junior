import type { Source } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import type { ConversationKind } from "@/chat/conversations/store";
import type { PromptLayout } from "@/core/prompt/layout";
import { juniorConversations } from "@/db/schema";
import { buildTurnPromptLayouts } from "@/turn-steps/prompt";
import { readTurnConversation } from "@/turn-steps/turn-behavior";
import {
  modelCalls,
  setModelReplies,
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

/** A parent message from `parentConversationId`. */
const parentMessage = (parentConversationId: string) =>
  ({
    source: {
      kind: "parent_message",
      parentConversationId,
    } satisfies Source,
    actor: { platform: "system", name: "parent" },
  }) as const;

/** A harness whose Conversation has `kind`, or none, as old rows have. */
async function harnessOf(kind: ConversationKind | null) {
  harness = await createTurnHarness(testApp());
  await setKind(kind);
}

/** Like `harnessOf`, under a new parent. Returns the parent's id. */
async function childHarnessOf(kind: ConversationKind | null) {
  harness = await createTurnHarness(testApp());
  const parent = await harness.addParent();
  await setKind(kind);
  return parent;
}

async function setKind(kind: ConversationKind | null) {
  await harness.engineCtx.executor
    .db()
    .update(juniorConversations)
    .set({ kind })
    .where(eq(juniorConversations.conversationId, harness.conversationId));
}

async function layouts() {
  return await buildTurnPromptLayouts(
    { executor: harness.engineCtx.executor, app: testApp() },
    testApp().config.bot.userName,
  );
}

/** Runs one Turn on `input` that the model answers with text. */
async function runTurn(input: Parameters<TurnHarness["send"]>[0]) {
  await setModelReplies([
    createAssistantMessage({ type: "text", text: "Done." }),
  ]);
  await harness.send(input);
  await harness.runUntilIdle();
  const [call] = await modelCalls();
  return call;
}

function turnInputOf(call: ModelCall | undefined): string | undefined {
  const text = JSON.stringify(call?.messages ?? []);
  return /<turn-input>\\n(.*?)\\n<\/turn-input>/.exec(text)?.[1];
}

function startsWith(layout: PromptLayout): RegExp {
  const text = layout.systemPrompt.map((section) => section.text).join("\n\n");
  return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
}

describe("the Prompt mode of core Turns", () => {
  it("gives a gated Automation run main's automation system prompt", async () => {
    await harnessOf("automation");
    const { slack } = await layouts();

    const call = await runTurn({ text: "Post the digest.", ...AUTOMATION_RUN });

    expect(systemPromptOf(call)).toMatch(startsWith(slack.automation));
    expect(systemPromptOf(call)).toContain("<automation-run");
    expect(turnInputOf(call)).toBe(
      "The automation sent the input of this Turn.",
    );
  });

  it("gives a person's Turn in an Automation Conversation the same system prompt", async () => {
    await harnessOf("automation");
    const { slack } = await layouts();

    const call = await runTurn({ text: "Why did it post that?" });

    expect(systemPromptOf(call)).toMatch(startsWith(slack.automation));
    expect(turnInputOf(call)).toBe("A person sent the input of this Turn.");
  });

  it("gives an agent's Turn in a child Thread main's thread system prompt", async () => {
    const parent = await childHarnessOf("thread");
    const { slack } = await layouts();

    const call = await runTurn({ text: "Check CI.", ...parentMessage(parent) });

    expect(systemPromptOf(call)).toMatch(startsWith(slack.thread));
    expect(turnInputOf(call)).toBe("An agent sent the input of this Turn.");
  });

  it("gives a Task's Turn main's local child agent system prompt", async () => {
    const parent = await childHarnessOf("task");
    const { local } = await layouts();

    const call = await runTurn({
      text: "Find the owner.",
      ...parentMessage(parent),
    });

    expect(systemPromptOf(call)).toMatch(startsWith(local.child_agent));
    expect(turnInputOf(call)).toBeUndefined();
  });

  it("gives a child Conversation with no kind main's local child agent system prompt", async () => {
    const parent = await childHarnessOf(null);
    const { local } = await layouts();

    const call = await runTurn({
      text: "Find the owner.",
      ...parentMessage(parent),
    });

    expect(systemPromptOf(call)).toMatch(startsWith(local.child_agent));
    expect(turnInputOf(call)).toBeUndefined();
  });

  it("gives a Lead's Turn main's lead system prompt", async () => {
    await harnessOf("lead");
    const { slack } = await layouts();

    const call = await runTurn({ text: "Plan the cutover." });

    expect(systemPromptOf(call)).toMatch(startsWith(slack.lead));
  });

  it("gives a local CLI Turn on a root Conversation main's runtime Turn behavior", async () => {
    await harnessOf("thread");

    const { behavior } = await readTurnConversation(
      harness.engineCtx,
      { conversationId: harness.conversationId },
      {
        source: {
          kind: "local",
          visibility: "private",
          conversationId: harness.conversationId,
        },
      },
    );

    expect(behavior.promptMode).toBe("conversation");
    expect(behavior).toMatchObject({
      relatedConversations: false,
      tools: { settings: false },
    });
  });

  it("keeps a root Conversation's system prompt, with no turn input", async () => {
    await harnessOf("thread");
    const { slack } = await layouts();

    const call = await runTurn({ text: "How many Turns?" });

    expect(systemPromptOf(call)).toMatch(startsWith(slack.conversation));
    expect(turnInputOf(call)).toBeUndefined();
  });

  it("reads the deployment's files once for the layouts of every Prompt mode", async () => {
    harness = await createTurnHarness(testApp());
    const before = records.length;

    await layouts();

    // The test app has no SOUL.md, so each read logs the default.
    expect(
      records
        .slice(before)
        .filter((record) => record.eventName === "soul.load.defaulted"),
    ).toHaveLength(1);
  });
});
