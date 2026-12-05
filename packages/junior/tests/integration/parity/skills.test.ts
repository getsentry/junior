// Skills on each engine: which skills a Turn lists and can load, what
// loadSkill returns, and the skill copies in the Conversation's Sandbox.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import {
  calls,
  delegate,
  resultsIn,
  SPARE_STEPS,
  startAgent,
} from "../../fixtures/agent-teams";
import type { AgentPrompt, AgentStep } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";
import type { TestSkill } from "../../fixtures/skill-dirs";

const THREAD_TS = "1712345.000100";
const SKILLS: TestSkill[] = [
  {
    name: "deploy-check",
    description: "Check a deploy.",
    body: "Run the deploy check. For rollbacks, see $secret-ops.",
  },
  {
    name: "secret-ops",
    description: "Secret operations.",
    body: "Do the secret thing.",
    disableModelInvocation: true,
  },
  {
    name: "other-manual",
    description: "Other manual skill.",
    body: "Other.",
    disableModelInvocation: true,
  },
];

function call(name: string, args: Record<string, unknown>): AgentStep {
  return { text: "", toolCalls: [{ name, arguments: args }] };
}

const loadSkill = (name: string) => call("loadSkill", { skill_name: name });

interface ToolRun {
  content: string;
  isError: unknown;
}

function firstResult(prompt: AgentPrompt): ToolRun | undefined {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return undefined;
  const block = last.content.find((part) => part["type"] === "tool_result");
  return (
    block && { content: String(block["content"]), isError: block["is_error"] }
  );
}

/**
 * Runs one Turn for each message in one thread, each with its model steps,
 * and returns the prompts and the result of each tool step.
 */
async function runTurns(
  engine: Engine,
  turns: Array<{ text: string; steps: AgentStep[] }>,
) {
  const fixture = await createEngineFixture({ engine, skills: SKILLS });
  fixture.model.reply(...turns.flatMap(({ steps }) => [...steps, "Done."]));
  for (const [index, { text }] of turns.entries()) {
    const ts = `1712345.000${index + 1}00`;
    await (index === 0
      ? fixture.mention({ text, ts })
      : fixture.mention({ text, ts, threadTs: THREAD_TS }));
    await fixture.drain();
  }
  const prompts = fixture.model.agentPrompts();
  return {
    prompts,
    results: prompts.map(firstResult).filter((run) => run !== undefined),
  };
}

const unknownSkill = (name: string) =>
  `Unknown skill: ${name}. Available skills: deploy-check, design-automation-skill, jr-rpc, secret-ops`;

describe.each(ENGINES)("skills on %s", { timeout: 60_000 }, (engine) => {
  describe("tools-guardian:manual-only-hidden", () => {
    it("leaves a manual-only skill out of the list and refuses to load it", async () => {
      const { prompts, results } = await runTurns(engine, [
        { text: "Check the deploy.", steps: [loadSkill("other-manual")] },
      ]);

      expect(prompts[0]!.system).toContain("<name>deploy-check</name>");
      expect(prompts[0]!.system).not.toContain("<name>other-manual</name>");
      expect(results).toEqual([
        { content: unknownSkill("other-manual"), isError: true },
      ]);
    });
  });

  describe("model-prompt:available-skills-model-invocable-only", () => {
    it("lists each model-invocable skill with its description and SKILL.md location", async () => {
      const { prompts } = await runTurns(engine, [
        { text: "Check the deploy.", steps: [] },
      ]);
      const listed = /<available-skills>[\s\S]*?<\/available-skills>/.exec(
        prompts[0]!.system,
      )?.[0];

      expect(listed).toContain(
        [
          "  <skill>",
          "    <name>deploy-check</name>",
          "    <description>Check a deploy.</description>",
          "    <location>/vercel/sandbox/skills/deploy-check/SKILL.md</location>",
          "  </skill>",
        ].join("\n"),
      );
      expect(listed).not.toMatch(/secret-ops|other-manual/);
    });
  });

  describe("tools-guardian:only-person-text-invokes", () => {
    it("does not unlock a manual-only skill that a parent agent's task names with $", async () => {
      const { fixture, run } = await delegate(
        { engine, skills: SKILLS },
        calls(startAgent({ task: "TASK-SKILL: Run $other-manual now." })),
      );
      fixture.model.replyIn(
        "TASK-SKILL",
        loadSkill("other-manual"),
        "CHILD-DONE",
        ...SPARE_STEPS,
      );

      const prompts = await run();

      expect(resultsIn(prompts, "TASK-SKILL")).toContain(
        unknownSkill("other-manual"),
      );
    });
  });

  describe("tools-guardian:plain-words-no-unlock", () => {
    it("does not unlock a manual-only skill named without $", async () => {
      const { results } = await runTurns(engine, [
        {
          text: "Use the other-manual skill please.",
          steps: [loadSkill("other-manual")],
        },
      ]);

      expect(results).toEqual([
        { content: unknownSkill("other-manual"), isError: true },
      ]);
    });
  });

  describe("tools-guardian:dollar-invoke-loads-skill", () => {
    it("lets the Turn load a manual-only skill that the person names with $", async () => {
      const { results } = await runTurns(engine, [
        { text: "Run $other-manual now.", steps: [loadSkill("other-manual")] },
      ]);

      expect(results).toEqual([
        {
          content: expect.stringContaining('"instructions":"Other."'),
          isError: false,
        },
      ]);
    });
  });

  describe("tools-guardian:two-manual-skills", () => {
    it("lets the Turn load both manual-only skills that one message names", async () => {
      const { results } = await runTurns(engine, [
        {
          text: "Run $secret-ops and then $other-manual.",
          steps: [loadSkill("secret-ops"), loadSkill("other-manual")],
        },
      ]);

      expect(results).toEqual([
        {
          content: expect.stringContaining(
            '"instructions":"Do the secret thing."',
          ),
          isError: false,
        },
        {
          content: expect.stringContaining('"instructions":"Other."'),
          isError: false,
        },
      ]);
    });
  });

  describe("tools-guardian:load-skill-result", () => {
    it("returns the skill's name, description, sandbox paths and instructions", async () => {
      const { results } = await runTurns(engine, [
        { text: "Check the deploy.", steps: [loadSkill("deploy-check")] },
      ]);
      const dir = "/vercel/sandbox/skills/deploy-check";

      expect(JSON.parse(results[0]!.content)).toEqual({
        skill_name: "deploy-check",
        description: "Check a deploy.",
        skill_dir: dir,
        working_directory: dir,
        location: `${dir}/SKILL.md`,
        path_resolution: `Resolve relative paths in this skill against ${dir}. For bash commands from this skill, cd to ${dir} first or use absolute paths.`,
        instructions: "Run the deploy check. For rollbacks, see $secret-ops.",
        loadable_skills: ["secret-ops"],
      });
    });
  });

  describe("tools-guardian:chained-skill-loadable", () => {
    it("loads a manual-only skill that a loaded skill names with $", async () => {
      const { results } = await runTurns(engine, [
        {
          text: "Check the deploy.",
          steps: [loadSkill("deploy-check"), loadSkill("secret-ops")],
        },
      ]);

      expect(results[1]).toEqual({
        content: expect.stringContaining(
          '"instructions":"Do the secret thing."',
        ),
        isError: false,
      });
    });
  });

  describe("tools-guardian:loaded-manual-skill-persists", () => {
    it("keeps a loaded manual-only skill loadable in a later Turn", async () => {
      const { results } = await runTurns(engine, [
        { text: "Run $other-manual now.", steps: [loadSkill("other-manual")] },
        { text: "Run it again.", steps: [loadSkill("other-manual")] },
      ]);

      expect(results.map(({ isError }) => isError)).toEqual([false, false]);
      expect(results[1]?.content).toContain('"instructions":"Other."');
    });
  });

  describe("tools-guardian:sandbox-gets-skill-copies", () => {
    it("copies every skill, manual-only ones too, into the Sandbox", async () => {
      const { results } = await runTurns(engine, [
        {
          text: "Check the deploy.",
          steps: [
            call("bash", {
              command:
                "ls /vercel/sandbox/skills && cat /vercel/sandbox/skills/secret-ops/SKILL.md",
            }),
          ],
        },
      ]);

      const { stdout } = z
        .object({ stdout: z.string() })
        .parse(JSON.parse(results[0]!.content));
      expect(stdout).toMatch(
        /^deploy-check\ndesign-automation-skill\nindex\.json\njr-rpc\nother-manual\nsecret-ops\n/,
      );
      expect(stdout).toContain("disable-model-invocation: true");
      expect(stdout).toContain("Do the secret thing.");
    });
  });
});
