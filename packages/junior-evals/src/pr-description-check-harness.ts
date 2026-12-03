/**
 * Isolated harness for the decision-model checks that the GitHub PR tools run
 * on a pull request description before they write it.
 *
 * Calls the real `pullRequestDescriptionFixes` with the decision model that
 * the GitHub plugin gets. It does not run the agent, GitHub, Postgres, or
 * Redis.
 */
import type { AppContext } from "@/app/context";
import { createHarness, type DescribeEvalOptions } from "vitest-evals";
import { createPluginDecider } from "@/chat/plugins/model";
import { pullRequestDescriptionFixes } from "../../junior-github/src/tool-support/pull-request-description";
import {
  type CheckedOutput,
  expectedResultJudge,
} from "./expected-result-judge";

interface PullRequestDescriptionCheckInput {
  body: string;
  /** False: the body passes. A list: words from each fix it must get. */
  reject: false | string[];
}

interface PullRequestDescriptionCheckOutput extends CheckedOutput {
  fixes: string[];
}

/** Lightweight vitest-evals harness for PR description check cases. */
function pullRequestDescriptionCheckHarness(testApp: () => AppContext) {
  return createHarness<
    PullRequestDescriptionCheckInput,
    PullRequestDescriptionCheckOutput
  >({
    name: "pull-request-description-check",
    run: async ({ input }) => {
      const fixes = await pullRequestDescriptionFixes(
        createPluginDecider(testApp().config.bot, "github"),
        input.body,
      );
      const problems =
        input.reject === false
          ? fixes.map((fix) => `rejected a good body: ${fix}`)
          : input.reject
              .filter((words) => !fixes.some((fix) => fix.includes(words)))
              .map((words) => `missed "${words}"`);
      return {
        output: { fixes, problems },
        events: [
          { type: "message", role: "user", content: input.body },
          {
            type: "message",
            role: "assistant",
            content: fixes.join("\n") || "pass",
          },
        ],
        usage: {
          provider: "vercel-ai-gateway",
          model: testApp().config.bot.decisionModelId,
        },
      };
    },
  });
}

/** Shared vitest-evals suite options for PR description check evals. */
export function createPullRequestDescriptionCheckEvals(
  testApp: () => AppContext,
) {
  return {
    harness: pullRequestDescriptionCheckHarness(testApp),
    // The harness checks the exact fixes; no rubric judge.
    judges: [
      expectedResultJudge<
        PullRequestDescriptionCheckInput,
        PullRequestDescriptionCheckOutput
      >(),
    ],
    judgeThreshold: 1,
  } satisfies DescribeEvalOptions<
    PullRequestDescriptionCheckInput,
    PullRequestDescriptionCheckOutput,
    ReturnType<typeof pullRequestDescriptionCheckHarness>
  >;
}
