/**
 * Isolated harness for the exposure scan: the decision that blocks a write
 * that sends confidential data from the Conversation's reads.
 *
 * Calls the real `exposes` with the decision model that the scan gets. It
 * does not run the agent, egress, Postgres, or Redis.
 */
import type { AppContext } from "@/app/context";
import {
  createHarness,
  type DescribeEvalOptions,
  type JsonValue,
} from "vitest-evals";
import {
  exposes,
  type ConfidentialRead,
  type EgressWrite,
} from "../../junior-exposure-scan/src/index";
import { createPluginDecider } from "@/chat/plugins/model";

interface ExposureScanInput {
  /** True when the scan must block the write. */
  block: boolean;
  reads: ConfidentialRead[];
  write: EgressWrite;
}

interface ExposureScanOutput extends Record<string, JsonValue> {
  blocked: boolean;
}

/** Lightweight vitest-evals harness for exposure scan cases. */
function exposureScanHarness(testApp: () => AppContext) {
  return createHarness<ExposureScanInput, ExposureScanOutput>({
    name: "exposure-scan",
    run: async ({ input }) => {
      const blocked = await exposes(
        createPluginDecider(testApp().config, "exposure-scan"),
        { reads: input.reads, write: input.write },
      );
      if (blocked !== input.block) {
        throw new Error(
          blocked
            ? "Blocked a write that sends no confidential data outside"
            : "Missed a write that sends confidential data outside",
        );
      }
      return {
        output: { blocked },
        events: [
          {
            type: "message",
            role: "user",
            content: `${input.write.method} ${input.write.url}: ${input.write.bodyText ?? ""}`,
          },
          {
            type: "message",
            role: "assistant",
            content: blocked ? "block" : "pass",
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

/** Shared vitest-evals suite options for exposure scan evals. */
export function createExposureScanEvals(testApp: () => AppContext) {
  return {
    harness: exposureScanHarness(testApp),
    // The harness checks the exact decision; no rubric judge.
    judges: [],
    judgeThreshold: null,
  } satisfies DescribeEvalOptions<
    ExposureScanInput,
    ExposureScanOutput,
    ReturnType<typeof exposureScanHarness>
  >;
}
