// Who child agents work for and what they reach: parent messages from two
// people, and the top-level agents that a root and its child find, on each
// engine.
import { describe, expect, it } from "vitest";
import { EVENT_WAIT_MS } from "@/chat/events/notification";
import {
  SPARE_STEPS,
  calls,
  messageAgent,
  promptWith,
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
  await fixture.advanceTime(EVENT_WAIT_MS / 1000);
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
        expect(found(finder[1])).toEqual([target]);
        expect(found(child[1])).toEqual([target]);
      });
    });
  },
);
