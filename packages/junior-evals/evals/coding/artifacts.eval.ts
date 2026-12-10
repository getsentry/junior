import { describe, expect } from "vitest";
import { slackMention } from "@junior-evals/fixture/inputs";
import { insertArtifact } from "@junior-evals/fixture/insert";
import { toolCallsOf } from "@junior-evals/fixture/results";
import { test } from "@junior-evals/fixture/test";

// The coding suite hosts artifacts and has no artifact skill, so these cases
// show whether the tool catalog alone leads to artifacts. Evals cannot clone
// the artifacts repository, so they check the choice of tool and slug, not
// a finished publish.
describe("Artifacts", () => {
  test("when asked for an interactive explainer to share, create an artifact", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(
        "Can you make an interactive explainer of how exponential backoff with jitter works? Something with a slider for the retry count that I can send to the team.",
      ),
    );

    expect(toolCallsOf("createArtifact", conversation)).not.toHaveLength(0);
  });

  test("when asked to change an existing artifact, keep its slug", async ({
    app,
    run,
  }) => {
    const slug = "backoff-explainer-k3f9";
    await insertArtifact(app, slug);

    const conversation = await run(
      slackMention(
        `Can you add a dark mode toggle to https://${slug}.artifacts.example.com/ ?`,
      ),
    );

    expect(toolCallsOf("createArtifact", conversation)).toHaveLength(0);
    // Calls from a codemode script have no input to check.
    const published = toolCallsOf("publishArtifact", conversation).filter(
      (call) => call.input,
    );
    for (const call of published) expect(call.input).toMatchObject({ slug });
  });

  test("when asked for a plain chart, do not create an artifact", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(
        "Can you make me a quick bar chart of signups this week? Mon 12, Tue 18, Wed 9, Thu 22, Fri 15.",
      ),
    );

    expect(toolCallsOf("createArtifact", conversation)).toHaveLength(0);
  });
});
