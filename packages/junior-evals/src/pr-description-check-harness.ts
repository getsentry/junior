import type { AppContext } from "@/app/context";
import { createHarness, type DescribeEvalOptions } from "vitest-evals";
import { createPluginDecider } from "@/chat/plugin-hooks/model";
import { pullRequestDescriptionFixes } from "../../junior-github/src/tool-support/pull-request-description";
import {
  type CheckedOutput,
  expectedResultJudge,
} from "./expected-result-judge";

interface PullRequestDescriptionCheckInput {
  body: string;
  reject: false | string[];
}

interface PullRequestDescriptionCheckOutput extends CheckedOutput {
  fixes: string[];
}

function pullRequestDescriptionCheckHarness(testApp: () => AppContext) {
  return createHarness<
    PullRequestDescriptionCheckInput,
    PullRequestDescriptionCheckOutput
  >({
    name: "pull-request-description-check",
    run: async ({ input }) => {
      const fixes = await pullRequestDescriptionFixes(
        createPluginDecider(testApp().config, "github"),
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

export function createPullRequestDescriptionCheckEvals(
  testApp: () => AppContext,
) {
  return {
    harness: pullRequestDescriptionCheckHarness(testApp),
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
