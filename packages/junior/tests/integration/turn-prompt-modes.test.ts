import type { Source } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import type { AppContext } from "@/app/context";
import type { ConversationKind } from "@/chat/conversations/store";
import { buildSystemPrompts } from "@/chat/system-prompt-table";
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
import {
  createAssistantMessage,
  fakeModelClient,
} from "../fixtures/model-stream";
import type { Context } from "@earendil-works/pi-ai";
import type { ModelClient } from "@/core/model/client";
import type { ToolDefinition } from "@/core/tool";
import { sendTool } from "../fixtures/turn-engine";
import { createTurnHarness, type TurnHarness } from "../fixtures/turn-harness";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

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
});

/**
 * `app` as the next deployment builds it: the first system prompt section
 * of each mode gets a new rule. Returns the section's name and new text.
 */
async function nextDeployment(app: AppContext) {
  const built = await buildSystemPrompts(
    app.plugins,
    app.config.bot.userName,
    app.paths.home,
  );
  const section = built.systemPrompts.slack.conversation[0]!;
  const changed = {
    name: section.name,
    after: `${section.text}\n\nA rule from the new deployment.`,
  };
  for (const modes of Object.values(built.systemPrompts)) {
    for (const sections of Object.values(modes)) {
      sections[0] = { ...sections[0]!, text: changed.after };
    }
  }
  return { app: { ...app, builtSystemPrompts: built }, changed };
}

/** A tool that the next deployment adds. */
const checkTool = { ...sendTool([]), name: "check", description: "Checks." };

/** A model client that gives `texts` in order and records each request. */
function recordingClient(texts: string[]) {
  const requests: Context[] = [];
  const fake = fakeModelClient(texts.map((text) => ({ type: "text", text })));
  const client: ModelClient = {
    complete: (request, signal) => {
      requests.push(structuredClone(request.context));
      return fake.complete(request, signal);
    },
  };
  return { client, requests };
}

/** The first request of a new Conversation on `app` with `tools`. */
async function firstRequest(app: AppContext, tools: ToolDefinition[]) {
  const { client, requests } = recordingClient(["Hello."]);
  const fresh = await createTurnHarness(app, {
    tools,
    appDatabase: true,
    client,
  });
  try {
    await fresh.send({ text: "hello" });
    await fresh.runUntilIdle();
  } finally {
    await fresh.close();
  }
  return requests[0]!;
}

describe("the system prompt and tools of a core Conversation across deployments", () => {
  async function runTurn(requests: Context[], text: string) {
    const before = requests.length;
    await harness.send({ text });
    await harness.runUntilIdle();
    return requests.slice(before);
  }

  it("keeps the first request's prompt and tools, sends the changes after the history, and folds them in at compaction", async () => {
    // The third reply fills this context window past the compaction
    // threshold.
    const app = {
      ...testApp(),
      config: {
        ...testApp().config,
        bot: { ...testApp().config.bot, contextWindowTokens: 60_000 },
      },
    };
    const { client, requests } = recordingClient([
      "One.",
      "Two.",
      "Three. ".repeat(25_000),
      "<summary>## Goal\n- Answer the person.</summary>",
      "Four.",
      "Five.",
    ]);
    harness = await createTurnHarness(app, {
      tools: [sendTool([])],
      appDatabase: true,
      client,
    });
    const [first] = await runTurn(requests, "first");
    const next = await nextDeployment(app);
    await harness.deploy(next.app, [sendTool([]), checkTool]);

    const [second] = await runTurn(requests, "second");
    const [third] = await runTurn(requests, "third");

    // The leading prompt and tools stay byte-identical, and one system
    // message after the first Turn's history sends only what changed.
    for (const request of [second, third]) {
      expect(request!.systemPrompt).toBe(first!.systemPrompt);
      expect(JSON.stringify(request!.tools)).toBe(JSON.stringify(first!.tools));
    }
    const updates = second!.messages.filter(({ role }) => role === "system");
    expect(updates).toEqual([
      expect.objectContaining({
        sections: { [next.changed.name]: next.changed.after },
        toolsAdded: [expect.objectContaining({ name: "check" })],
      }),
    ]);
    expect(second!.messages.indexOf(updates[0]!)).toBeGreaterThan(
      first!.messages.length,
    );
    expect(third!.messages.slice(0, second!.messages.length)).toEqual(
      second!.messages,
    );

    // Compaction folds the update into the system prompt, and the new
    // History version keeps this deployment's prompt and tools.
    const fourth = await runTurn(requests, "fourth");
    const [fifth] = await runTurn(requests, "fifth");
    expect((await harness.events()).map(({ data }) => data.type)).toContain(
      "compaction",
    );
    const compacted = fourth.at(-1)!;
    const fresh = await firstRequest(next.app, [sendTool([]), checkTool]);
    expect(compacted.messages.map(({ role }) => role)).not.toContain("system");
    expect(compacted.systemPrompt).toBe(fresh.systemPrompt);
    expect(JSON.stringify(compacted.tools)).toBe(JSON.stringify(fresh.tools));
    expect(fifth!.systemPrompt).toBe(compacted.systemPrompt);
    expect(JSON.stringify(fifth!.tools)).toBe(JSON.stringify(compacted.tools));
  });

  it("folds the changes into the system prompt for a model that takes no later system message, as main does", async () => {
    const app = {
      ...testApp(),
      config: {
        ...testApp().config,
        bot: { ...testApp().config.bot, modelId: "anthropic/claude-sonnet-5" },
      },
    };
    const { client, requests } = recordingClient(["One.", "Two."]);
    harness = await createTurnHarness(app, {
      tools: [sendTool([])],
      appDatabase: true,
      client,
    });
    await runTurn(requests, "first");
    const next = await nextDeployment(app);
    await harness.deploy(next.app, [sendTool([]), checkTool]);

    const [second] = await runTurn(requests, "second");

    // The request is the one that a new Conversation gets.
    const fresh = await firstRequest(next.app, [sendTool([]), checkTool]);
    expect(second!.systemPrompt).toBe(fresh.systemPrompt);
    expect(JSON.stringify(second!.tools)).toBe(JSON.stringify(fresh.tools));
    expect(second!.messages.map(({ role }) => role)).not.toContain("system");
    // The history keeps the change against the first request's prefix.
    const updates = (await harness.history()).filter(
      ({ role }) => role === "system",
    );
    expect(updates.at(-1)).toMatchObject({
      sections: { [next.changed.name]: next.changed.after },
      toolsAdded: [expect.objectContaining({ name: "check" })],
    });
  });
});
