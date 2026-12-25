import { describe, expect, it } from "vitest";
import * as z from "zod";
import {
  calls,
  delegateWith,
  resultsIn,
  SPARE_STEPS,
  startAgent,
} from "../fixtures/agent-teams";
import {
  messageTexts,
  type AgentPrompt,
  type AgentStep,
} from "../fixtures/ai-gateway";
import { createEngineFixture } from "../fixtures/engine";
import type { TestSkill } from "../fixtures/skill-dirs";

const THREAD_TS = "1712345.000100";
const SKILLS: TestSkill[] = [
  {
    name: "deploy-check",
    description: "Check a deploy.",
    body: "Run the deploy check. For rollbacks, see $secret-ops.",
    exposure: "direct",
  },
  {
    name: "secret-ops",
    description: "Secret operations.",
    body: "Do the secret thing.",
    disableModelInvocation: true,
  },
  {
    name: "release-notes",
    description: "Write release notes.",
    body: "Write them from the merged pull requests.",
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

async function runTurns(turns: Array<{ text: string; steps: AgentStep[] }>) {
  const fixture = await createEngineFixture({ skills: SKILLS });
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

const TRIAGE: TestSkill = {
  name: "triage",
  description: "Triage an issue.",
  body: "Triage it.",
  exposure: "direct",
};

const sectionTags = (prompt: AgentPrompt) =>
  messageTexts(prompt).flatMap((text) =>
    [
      ...text.matchAll(
        /^<(available-skills|tool-guidance|workspaces|script-tools|active-mcp-catalogs)>/gm,
      ),
    ].map((match) => match[1]),
  );

async function deployBetweenTurns() {
  const fixture = await createEngineFixture({ skills: SKILLS });
  fixture.model.reply("One.", "Two.", loadSkill("triage"), "Three.");
  await fixture.mention({ text: "First.", ts: THREAD_TS });
  await fixture.drain();
  await fixture.mention({
    text: "Second.",
    ts: "1712345.000200",
    threadTs: THREAD_TS,
  });
  await fixture.drain();
  await fixture.deploySkill(TRIAGE);
  await fixture.mention({
    text: "Triage this issue.",
    ts: "1712345.000300",
    threadTs: THREAD_TS,
  });
  await fixture.drain();
  const [first, second, third, afterLoad] = fixture.model.agentPrompts();
  return {
    turns: [first!, second!, third!] as const,
    loaded: firstResult(afterLoad!),
  };
}

const unknownSkill = (name: string) =>
  `Unknown skill: ${name}. Available skills: deploy-check, design-automation-skill, jr-rpc, release-notes, secret-ops`;

describe("skills", { timeout: 60_000 }, () => {
  describe("tools-guardian:manual-only-hidden", () => {
    it("leaves a manual-only skill out of the list and refuses to load it", async () => {
      const { prompts, results } = await runTurns([
        { text: "Check the deploy.", steps: [loadSkill("other-manual")] },
      ]);

      expect(prompts[0]!.system).toContain("- deploy-check: ");
      expect(prompts[0]!.system).not.toContain("- other-manual: ");
      expect(results).toEqual([
        { content: unknownSkill("other-manual"), isError: true },
      ]);
    });
  });

  describe("model-prompt:available-skills-direct-only", () => {
    it("lists each direct skill with its description, and says that there are more", async () => {
      const { prompts } = await runTurns([
        { text: "Check the deploy.", steps: [] },
      ]);
      const listed = /<available-skills>[\s\S]*?<\/available-skills>/.exec(
        prompts[0]!.system,
      )?.[0];

      expect(listed).toContain("\n- deploy-check: Check a deploy.\n");
      expect(listed).not.toMatch(
        /secret-ops|other-manual|release-notes|design-automation-skill/,
      );
      expect(listed).toContain(
        "This workspace has more skills. `searchTools` finds them.",
      );
    });
  });

  describe("tools-guardian:deferred-skill-loads-by-name", () => {
    it("loads a skill that the prompt does not list, by its exact name", async () => {
      const { results } = await runTurns([
        { text: "Write the notes.", steps: [loadSkill("release-notes")] },
      ]);

      expect(results).toEqual([
        {
          content: expect.stringContaining(
            "Write them from the merged pull requests.",
          ),
          isError: false,
        },
      ]);
    });
  });

  describe("model-prompt:capability-sections-delta", () => {
    it("folds the first sections into the system prompt, and later sends only a changed one", async () => {
      const { turns } = await deployBetweenTurns();
      const [first, second, third] = turns;

      expect(first.system).toContain("<available-skills>");
      expect(sectionTags(first)).toEqual([]);
      expect(sectionTags(second)).toEqual([]);
      expect(sectionTags(third)).toEqual(["available-skills"]);
      expect(messageTexts(third).join("\n")).toContain("- triage: ");
      expect(third.system).toBe(first.system);
    });
  });

  describe("model-prompt:capability-sections-after-cold-cache", () => {
    it("gives a Turn after the prompt cache goes cold the sections that a new Thread gets", async () => {
      const fixture = await createEngineFixture({ skills: SKILLS });
      fixture.model.reply("One.", "Two.", "Three.");
      await fixture.mention({ text: "First.", ts: THREAD_TS });
      await fixture.drain();
      await fixture.deploySkill(TRIAGE);
      await fixture.advanceTime(10 * 60);
      await fixture.mention({
        text: "Second.",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      await fixture.mention({ text: "New Thread.", ts: "1712346.000100" });
      await fixture.drain();
      const [first, cold, fresh] = fixture.model.agentPrompts();

      expect(first!.system).not.toContain("- triage: ");
      expect(cold!.system).toBe(fresh!.system);
    });
  });

  describe("tools-guardian:skill-added-by-deploy", () => {
    it("loads a skill that a deploy added after the first Turn", async () => {
      const { loaded } = await deployBetweenTurns();

      expect(loaded?.isError).toBe(false);
      expect(loaded?.content).toContain('"instructions":"Triage it."');
    });
  });

  describe("tools-guardian:only-person-text-invokes", () => {
    it("does not unlock a manual-only skill that a parent agent's task names with $", async () => {
      const { fixture, run } = await delegateWith(
        { skills: SKILLS },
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
      const { results } = await runTurns([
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
      const { results } = await runTurns([
        { text: "Run $other-manual now.", steps: [loadSkill("other-manual")] },
      ]);

      expect(results).toEqual([
        {
          content: expect.stringContaining('"instructions":"Other."'),
          isError: false,
        },
      ]);
    });

    it("gives each skill that the person names with $ in an <invoked-skill> part after their message, once", async () => {
      const { prompts, results } = await runTurns([
        { text: "Run $deploy-check now.", steps: [] },
        { text: "Check it again.", steps: [] },
      ]);
      const dir = "/vercel/sandbox/skills/deploy-check";
      const invoked = (prompt: AgentPrompt) =>
        messageTexts(prompt).filter((text) =>
          text.startsWith("<invoked-skill"),
        );

      const texts = messageTexts(prompts[0]!);
      expect(texts.at(-2)).toContain("Run $deploy-check now.");
      expect(texts.at(-1)).toBe(
        [
          '<invoked-skill name="deploy-check">',
          "description: Check a deploy.",
          `skill_dir: ${dir}`,
          `working_directory: ${dir}`,
          `location: ${dir}/SKILL.md`,
          `path_resolution: Resolve relative paths in this skill against ${dir}. For bash commands from this skill, cd to ${dir} first or use absolute paths.`,
          "loadable_skills: secret-ops",
          "",
          "Run the deploy check. For rollbacks, see $secret-ops.",
          "</invoked-skill>",
        ].join("\n"),
      );
      expect(invoked(prompts[1]!)).toEqual([texts.at(-1)]);
      expect(results).toEqual([]);
    });

    it("keeps a manual-only skill that the person invoked loadable in a later Turn", async () => {
      const { prompts, results } = await runTurns([
        { text: "Run $other-manual now.", steps: [] },
        { text: "Run it again.", steps: [loadSkill("other-manual")] },
      ]);

      expect(messageTexts(prompts[0]!).at(-1)).toMatch(
        /^<invoked-skill name="other-manual">\n[\s\S]*\nOther\.\n<\/invoked-skill>$/,
      );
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
      const { results } = await runTurns([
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
      const { results } = await runTurns([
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
      const { results } = await runTurns([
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
      const { results } = await runTurns([
        { text: "Run $other-manual now.", steps: [loadSkill("other-manual")] },
        { text: "Run it again.", steps: [loadSkill("other-manual")] },
      ]);

      expect(results.map(({ isError }) => isError)).toEqual([false, false]);
      expect(results[1]?.content).toContain('"instructions":"Other."');
    });
  });

  describe("tools-guardian:sandbox-gets-skill-copies", () => {
    it("copies every skill, manual-only ones too, into the Sandbox", async () => {
      const { results } = await runTurns([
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
        /^deploy-check\ndesign-automation-skill\nindex\.json\njr-rpc\nother-manual\nrelease-notes\nsecret-ops\n/,
      );
      expect(stdout).toContain("disable-model-invocation: true");
      expect(stdout).toContain("Do the secret thing.");
    });
  });
});
