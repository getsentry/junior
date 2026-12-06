import { describe, expect } from "vitest";
import { slackMention } from "@junior-evals/fixture/inputs";
import { completedToolCalls } from "@junior-evals/fixture/results";
import { test } from "@junior-evals/fixture/test";

// Scheduled work that needs GitHub runs in the coding suite, which has the
// GitHub plugin, as production does.
describe("Scheduled coding automations", () => {
  test("when asked for nightly fix PRs, omit success notifications by default", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(
        "every night at 2am Pacific, open PRs to fix failing CI checks in getsentry/junior.",
      ),
    );

    const creates = completedToolCalls("createAutomation", conversation);
    expect(creates).toHaveLength(1);
    const { outcomes } = creates[0]!.input as { outcomes?: unknown[] };
    expect(outcomes ?? []).toEqual([]);
    expect(creates[0]!.input).toMatchObject({
      trigger: {
        type: "schedule",
        schedule: {
          kind: "recurring",
          frequency: "daily",
          time: "02:00",
          timezone: "America/Los_Angeles",
        },
      },
    });
  });
});
