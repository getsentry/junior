// Who child agents work for and what they reach: parent messages from two
// people, the Actor of a parent's Turn for a child's result, and the
// top-level agents that a root and its child find, on each engine.
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  calls,
  messageAgent,
  promptWith,
  rootResults,
  startAgent,
  toolResults,
} from "../../fixtures/agent-teams";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  OTHER_WEB_VIEWER_EMAIL,
} from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const settle = async (fixture: Fixture) => {
  await fixture.drain();
  await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
  await fixture.drain();
};

const findBacklog = {
  name: "executeTool",
  arguments: { tool_name: "listAgents", arguments: { query: "backlog" } },
};

// The Conversations that the listAgents result in a request names.
const found = (prompt: Parameters<typeof toolResults>[0]) =>
  (
    JSON.parse(toolResults(prompt)[0]!) as {
      agents: Array<{ conversation_id: string }>;
    }
  ).agents.map((agent) => agent.conversation_id);

// Its `who` tool returns the email of the person whose Identity the Turn's
// tools use, as a credential lookup resolves it, or null for a system Actor.
const whoPlugin = defineJuniorPlugin({
  manifest: { name: "who", displayName: "Who", description: "Who" },
  hooks: {
    tools: () => ({
      who: definePluginTool({
        exposure: "direct",
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
          readOnlyHint: true,
        },
        outputSchema: pluginToolOutputSchema,
        description: "Name the person this Turn acts for.",
        inputSchema: z.object({}),
        execute: async (_input, _options, ctx) => ({
          email: (await ctx.users.resolveActor())?.user?.email ?? null,
        }),
      }),
    }),
  },
});
const askWho = calls({ name: "who_who", arguments: {} });

describe.each(ENGINES)(
  "child agent Actors on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("agent-teams:spawn-separate-turns-per-actor", () => {
      it("runs parent messages from two people as separate child Turns", async () => {
        const fixture = await createEngineFixture({ engine });
        const held = heldReply("Worker done.");
        let bobSent!: () => void;
        const bobDone = new Promise<void>((resolve) => {
          bobSent = resolve;
        });
        fixture.model.replyIn(
          "ASK-ALICE",
          calls(messageAgent("worker", "WORK-ALICE")),
          {
            text: () => {
              held.release();
              return "Sent for Alice.";
            },
          },
          ...SPARE_STEPS,
          ...SPARE_STEPS,
        );
        fixture.model.replyIn(
          "ASK-BOB",
          calls(messageAgent("worker", "WORK-BOB")),
          {
            text: () => {
              bobSent();
              return "Sent for Bob.";
            },
          },
        );
        fixture.model.replyIn("WORK-", "Work done.", ...SPARE_STEPS);
        fixture.model.replyIn("TASK-WORKER", held.step, ...SPARE_STEPS);
        fixture.model.reply(
          calls(startAgent({ task: "TASK-WORKER.", name: "worker" })),
          "Started.",
          ...SPARE_STEPS,
        );
        const { leadId } = await fixture.createLead({ name: "Deploys" });
        await fixture.webJoin(leadId, OTHER_WEB_VIEWER_EMAIL);
        await fixture.webMessage({
          text: "Start a worker.",
          conversationId: leadId,
        });
        // Both messages wait while the child works, so they could share a
        // Turn.
        const ran = held.requested.then(async () => {
          await fixture.webMessage({
            text: "ASK-BOB",
            conversationId: leadId,
            viewerEmail: OTHER_WEB_VIEWER_EMAIL,
          });
          await bobDone;
          await fixture.webMessage({
            text: "ASK-ALICE",
            conversationId: leadId,
          });
        });
        await fixture.drain();
        await ran;
        await settle(fixture);

        // Each message starts its own child Turn.
        const workTurns = fixture.model
          .agentPrompts()
          .map((prompt) => messageTexts(prompt).at(-1) ?? "")
          .filter((text) => text.includes("WORK-"));
        expect(workTurns).toEqual([
          "<parent-agent-task>\nWORK-BOB\n</parent-agent-task>",
          "<parent-agent-task>\nWORK-ALICE\n</parent-agent-task>",
        ]);
      });
    });

    describe("agent-teams:top-level-find-targets", () => {
      it("finds a public root as a target, also from a child agent", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.replyIn(
          "TASK-FIND",
          calls(findBacklog),
          "Child found.",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn(
          "FIND-IT",
          calls(findBacklog, startAgent({ task: "TASK-FIND." })),
          "Found.",
          ...SPARE_STEPS,
        );
        fixture.model.reply("Target.", ...SPARE_STEPS);
        await fixture.mention({
          text: "Classifier queue backlog",
          ts: "target",
        });
        await settle(fixture);
        await fixture.mention({ text: "FIND-IT", ts: "finder" });
        await settle(fixture);

        const prompts = fixture.model.agentPrompts();
        const target = fixture.conversationId("target");
        const finder = prompts.filter(
          (prompt) =>
            promptWith([prompt], "FIND-IT") &&
            !promptWith([prompt], "TASK-FIND"),
        );
        const child = prompts.filter((prompt) =>
          promptWith([prompt], "TASK-FIND"),
        );
        const childId = JSON.parse(toolResults(finder[1])[1]!)
          .conversation_id as string;
        // Other tests' public roots share the database, so count only the
        // Conversations that this test creates.
        const own = new Set([
          target,
          fixture.conversationId("finder"),
          childId,
        ]);
        const foundOwn = (prompt: (typeof prompts)[number] | undefined) =>
          found(prompt).filter((id) => own.has(id));
        expect(foundOwn(finder[1])).toEqual([target]);
        // Every fixture embedding is one vector, so a root matches by meaning
        // once its summary embedding is stored. The child's parent root gets
        // one when its Turn ends, before or after the child searches.
        expect(foundOwn(child[1])).toContain(target);
        expect(foundOwn(child[1])).not.toContain(childId);
      });
    });

    describe("agent-teams:result-person-thread-turn-system-actor", () => {
      it("runs the parent's Turn for a person's Thread Turn as no person", async () => {
        const fixture = await createEngineFixture({
          engine,
          plugins: [whoPlugin],
        });
        // Each request routes by the first marker that it contains.
        fixture.model.replyIn("PERSON-IN-THREAD", "THREAD-PERSON-DONE");
        fixture.model.replyIn(
          "THREAD-PERSON-DONE",
          askWho,
          "Noted the person.",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn(
          "THREAD-TASK-DONE",
          askWho,
          "Noted the task.",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn("TASK-THREAD", "THREAD-TASK-DONE");
        fixture.model.reply(
          calls(
            startAgent({ task: "TASK-THREAD.", title: "Dig", kind: "thread" }),
          ),
          "Started.",
        );
        await fixture.webMessage({ text: PERSON_TEXT });
        await settle(fixture);
        const threadId = JSON.parse(
          rootResults(fixture.model.agentPrompts(), 1)[0]!,
        ).conversation_id as string;
        await fixture.webMessage({
          text: "PERSON-IN-THREAD",
          conversationId: threadId,
        });
        await settle(fixture);

        // The parent's Turn for its own task's result runs as the person who
        // gave the task; the one for the person's Thread Turn runs as no one.
        const whoResults = fixture.model
          .agentPrompts()
          .flatMap((prompt) => toolResults(prompt))
          .filter((result) => result.includes("email"));
        expect(whoResults.map((result) => JSON.parse(result))).toEqual([
          { email: "alice@example.com" },
          { email: null },
        ]);
      });
    });
  },
);
