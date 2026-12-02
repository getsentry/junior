// Starting child agents with startAgent and listing the team with
// listAgents, on each engine. Each child's task text routes its model
// requests, since children run beside their parent in any order.
import { describe, expect, it } from "vitest";
import {
  messageTexts,
  type AgentPrompt,
  type AgentStep,
} from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const PERSON_TEXT = "delegate the checks";

const startAgent = (args: Record<string, unknown>) => ({
  name: "startAgent",
  arguments: args,
});

const listAgents = {
  name: "executeTool",
  arguments: { tool_name: "listAgents", arguments: {} },
};

/** Tool calls in one model step, with no text. */
const calls = (...toolCalls: AgentStep["toolCalls"] & {}): AgentStep => ({
  text: "",
  toolCalls,
});

// Main also runs a Turn for each child's result, which has the steps left.
const SPARE_STEPS = ["Noted.", "Noted.", "Noted."];

/** The text of each tool result in a prompt's last message, in call order. */
function toolResults(prompt: AgentPrompt | undefined): string[] {
  const content = prompt?.messages.at(-1)?.content;
  return Array.isArray(content)
    ? content.flatMap((block) =>
        block["type"] === "tool_result" ? [String(block["content"])] : [],
      )
    : [];
}

/** The prompt of the first request whose messages contain `text`. */
function promptWith(prompts: readonly AgentPrompt[], text: string) {
  return prompts.find((prompt) =>
    messageTexts(prompt).some((each) => each.includes(text)),
  );
}

/** The tool results of the root's model request `step`, from 0. */
function rootResults(prompts: readonly AgentPrompt[], step: number) {
  return toolResults(
    prompts.filter((prompt) => promptWith([prompt], PERSON_TEXT))[step],
  );
}

async function delegate(engine: Engine, ...rootSteps: AgentStep[]) {
  const fixture = await createEngineFixture({ engine });
  fixture.model.reply(...rootSteps, "Started.", ...SPARE_STEPS);
  return {
    fixture,
    run: async () => {
      await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
      await fixture.drain();
      return fixture.model.agentPrompts();
    },
  };
}

describe.each(ENGINES)("child agents on %s", { timeout: 120_000 }, (engine) => {
  describe("agent-teams:spawn-creates-child", () => {
    it("returns the child's id, and the child runs its task", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(startAgent({ task: "Check the logs for TASK-LOGS." })),
      );
      fixture.model.replyIn("TASK-LOGS", "The logs are clean.", ...SPARE_STEPS);

      const prompts = await run();

      const [result] = rootResults(prompts, 1);
      expect(JSON.parse(result!)).toEqual({
        conversation_id: expect.stringMatching(/^agent:/),
      });
      const child = promptWith(prompts, "TASK-LOGS");
      expect(messageTexts(child!).at(-1)).toBe(
        "<parent-agent-task>\nCheck the logs for TASK-LOGS.\n</parent-agent-task>",
      );
      expect(fixture.slackPosts(THREAD_TS)[0]).toBe("Started.");
    });
  });

  describe("agent-teams:spawn-agent-type", () => {
    it("puts the agent type's instructions before the task", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(
          startAgent({ task: "Find TASK-EXPLORE.", agent_type: "explore" }),
        ),
      );
      fixture.model.replyIn("TASK-EXPLORE", "Found it.", ...SPARE_STEPS);

      const child = promptWith(await run(), "TASK-EXPLORE");

      expect(messageTexts(child!).at(-1)).toMatch(
        /^<parent-agent-task>\nYou are an explore agent\. [^\n]+\n\nFind TASK-EXPLORE\.\n<\/parent-agent-task>$/,
      );
    });
  });

  describe("agent-teams:spawn-name-in-use", () => {
    it("refuses a second child with a name that a child has", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(
          startAgent({ task: "First TASK-NAMED.", name: "logs" }),
          startAgent({ task: "Second TASK-SECOND.", name: "logs" }),
        ),
      );
      fixture.model.replyIn("TASK-NAMED", "Done.", ...SPARE_STEPS);

      const prompts = await run();

      expect(rootResults(prompts, 1)[1]).toBe(
        'A child agent named "logs" already exists. Use messageAgent to give it more work, or choose a different name.',
      );
      expect(promptWith(prompts, "TASK-SECOND")).toBeUndefined();
    });
  });

  describe("agent-teams:spawn-name-parent-reserved", () => {
    it('refuses the name "parent"', async () => {
      const { run } = await delegate(
        engine,
        calls(startAgent({ task: "TASK-PARENT.", name: "parent" })),
      );

      const prompts = await run();

      expect(rootResults(prompts, 1)).toEqual([
        'Invalid tool arguments: name: "parent" is reserved',
      ]);
      expect(promptWith(prompts, "TASK-PARENT")).toBeUndefined();
    });
  });

  describe("agent-teams:spawn-fresh-unnamed", () => {
    it("starts each unnamed child as a new Conversation with no history", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(
          startAgent({ task: "One TASK-ONE." }),
          startAgent({ task: "Two TASK-TWO." }),
        ),
      );
      fixture.model.replyIn("TASK-ONE", "One done.", ...SPARE_STEPS);
      fixture.model.replyIn("TASK-TWO", "Two done.", ...SPARE_STEPS);

      const prompts = await run();

      const ids = rootResults(prompts, 1).map(
        (result) => JSON.parse(result).conversation_id,
      );
      expect(new Set(ids).size).toBe(2);
      for (const task of ["TASK-ONE", "TASK-TWO"]) {
        const texts = messageTexts(promptWith(prompts, task)!);
        // The Turn context, then the task: nothing from the parent.
        expect(texts).toHaveLength(2);
        expect(texts.join()).not.toContain(PERSON_TEXT);
      }
    });
  });

  describe("agent-teams:spawn-kind-default-task", () => {
    it('starts a Task unless kind is "thread"', async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(
          startAgent({ task: "TASK-DEFAULT.", title: "Default" }),
          startAgent({ task: "TASK-THREAD.", title: "Thread", kind: "thread" }),
        ),
        calls(listAgents),
      );
      fixture.model.replyIn("TASK-DEFAULT", "Done.", ...SPARE_STEPS);
      fixture.model.replyIn("TASK-THREAD", "Done.", ...SPARE_STEPS);

      const prompts = await run();

      const [listing] = rootResults(prompts, 2);
      const kinds = Object.fromEntries(
        JSON.parse(listing!).agents.map(
          (agent: { title: string; kind: string }) => [agent.title, agent.kind],
        ),
      );
      expect(kinds).toEqual({ Default: "task", Thread: "thread" });
    });
  });

  describe("agent-teams:listagents-team", () => {
    it("lists a root's children, and a child's parent and siblings", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(
          startAgent({ task: "TASK-LISTER.", title: "Lister", name: "lister" }),
          startAgent({ task: "TASK-SIBLING.", title: "Sibling" }),
        ),
        calls(listAgents),
      );
      fixture.model.replyIn(
        "TASK-LISTER",
        calls(listAgents),
        "Listed.",
        ...SPARE_STEPS,
      );
      fixture.model.replyIn("TASK-SIBLING", "Done.", ...SPARE_STEPS);

      const prompts = await run();

      const ids = rootResults(prompts, 1).map(
        (result) => JSON.parse(result).conversation_id,
      );
      const [rootListing] = rootResults(prompts, 2);
      expect(JSON.parse(rootListing!).agents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            relation: "child",
            conversation_id: ids[0],
            name: "lister",
            kind: "task",
            title: "Lister",
            status: expect.any(String),
          }),
          expect.objectContaining({
            relation: "child",
            conversation_id: ids[1],
            title: "Sibling",
          }),
        ]),
      );
      const lister = prompts.find(
        (prompt) =>
          promptWith([prompt], "TASK-LISTER") &&
          toolResults(prompt).length === 1,
      );
      const relations = JSON.parse(toolResults(lister)[0]!).agents.map(
        (agent: { relation: string }) => agent.relation,
      );
      expect(relations.sort()).toEqual(["parent", "self", "sibling"]);
    });
  });
});
