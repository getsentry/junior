// The request text of a Turn on each engine: what plugin hooks read as
// `text`, and what can unlock a manual-only skill. An Automation run's
// instructions are its creator's request, without the task and Event text
// around them. A parent agent's task is a request too, but it unlocks no
// skill.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import {
  calls,
  delegate,
  SPARE_STEPS,
  startAgent,
  toolResults,
} from "../../fixtures/agent-teams";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const SKILL = {
  name: "manual-digest",
  description: "Post the manual digest.",
  body: "DIGEST-BODY steps.",
  disableModelInvocation: true,
};

/** A plugin whose userPrompt hook records each request text it reads. */
function recordingPlugin() {
  const texts: string[] = [];
  const plugin = defineJuniorPlugin({
    manifest: { name: "recall", displayName: "Recall", description: "Recall" },
    hooks: {
      userPrompt: (ctx) => {
        texts.push(ctx.text);
        return [];
      },
    },
  });
  return { plugin, texts };
}

describe.each(ENGINES)("request text on %s", { timeout: 60_000 }, (engine) => {
  describe("product-features:auto-run-instructions-are-request", () => {
    it("unlocks a skill that the instructions name, and gives hooks the instructions as request text", async () => {
      const { plugin, texts } = recordingPlugin();
      const fixture = await createEngineFixture({
        engine,
        skills: [SKILL],
        plugins: [plugin],
      });
      fixture.model.reply(
        {
          text: "",
          toolCalls: [
            { name: "loadSkill", arguments: { skill_name: "manual-digest" } },
          ],
        },
        {
          text: "",
          toolCalls: [{ name: "reply", arguments: { text: "The digest." } }],
        },
      );

      await fixture.scheduledRunDue("Run $manual-digest for the repo.");
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(toolResults(prompts[1])).toEqual([
        expect.stringContaining("DIGEST-BODY steps."),
      ]);
      expect(texts[0]).toBe("Run $manual-digest for the repo.");
    });
  });

  describe("agent-teams:parent-task-is-request", () => {
    it("gives a child's hooks its parent's task as request text", async () => {
      const { plugin, texts } = recordingPlugin();
      const { fixture, run } = await delegate(
        { engine, plugins: [plugin] },
        calls(startAgent({ task: "TASK-X: check the deploys." })),
      );
      fixture.model.replyIn("TASK-X", "CHILD-DONE", ...SPARE_STEPS);

      await run();

      expect(texts.slice(0, 2)).toEqual([
        "delegate the checks",
        "TASK-X: check the deploys.",
      ]);
    });
  });
});
