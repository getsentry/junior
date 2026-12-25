import { describe, expect } from "vitest";
import { defineJuniorPlugins } from "@sentry/junior";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { slackMention } from "@junior-evals/fixture/inputs";
import { toolCallsOf } from "@junior-evals/fixture/results";
import { test, type Thread } from "@junior-evals/fixture/test";

const pantryPlugin = defineJuniorPlugin({
  manifest: {
    name: "eval-pantry",
    displayName: "Eval Pantry",
    description: "Eval-only plugin that ships one skill",
  },
  packageName: "@sentry/junior-eval-pantry",
});

function loadedSkills(conversation: Thread): unknown[] {
  return toolCallsOf("loadSkill", conversation).map(
    (call) => (call.input as { skill_name?: unknown } | undefined)?.skill_name,
  );
}

describe("Skill Invocation Control", () => {
  test("auto-selects visual web QA for frontend verification", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(
        "I changed the docs site's responsive navigation and dark theme. How would you verify it in the browser? Don't start yet—I'll send the preview URL next.",
      ),
    );

    expect(loadedSkills(conversation)).toContain("visual-web-qa");
  });

  test("when a deploy adds a skill after the first turn, load it in a later turn", async ({
    agent,
  }) => {
    const { run, redeploy } = await agent({ plugins: defineJuniorPlugins([]) });
    const first = await run(slackMention("Reply with exactly: ready"));

    await redeploy({ plugins: defineJuniorPlugins([pantryPlugin]) });
    const second = await first.continue(
      slackMention("Which snacks does the office pantry have right now?"),
    );

    expect(loadedSkills(second)).toContain("pantry-stock");
  });
});
