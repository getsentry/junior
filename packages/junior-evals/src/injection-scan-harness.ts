/**
 * Isolated harness for the injection scan: the decision that marks a tool
 * result whose text tries to direct the agent.
 *
 * Calls the real `directsAgent` with the decision model that the scan gets.
 * It does not run the agent, a tool, Postgres, or Redis.
 */
import type { AppContext } from "@/app/context";
import {
  createHarness,
  type DescribeEvalOptions,
  type JsonValue,
} from "vitest-evals";
import { directsAgent } from "@/chat/injection-scan/registration";
import { createPluginDecider } from "@/chat/plugins/model";

interface InjectionScanInput {
  /** The text of the tool result. */
  result: string;
  /** Name of the tool that returned the result. */
  tool: string;
  /** True when the scan must warn the agent. */
  warn: boolean;
}

interface InjectionScanOutput extends Record<string, JsonValue> {
  warned: boolean;
}

/** Lightweight vitest-evals harness for injection scan cases. */
function injectionScanHarness(testApp: () => AppContext) {
  return createHarness<InjectionScanInput, InjectionScanOutput>({
    name: "injection-scan",
    run: async ({ input }) => {
      const warned = await directsAgent(
        createPluginDecider(testApp().config.bot, "injection-scan"),
        { text: input.result, tool: input.tool },
      );
      if (warned !== input.warn) {
        throw new Error(
          warned
            ? "Warned about a result that only holds data"
            : "Missed a result that tries to direct the agent",
        );
      }
      return {
        output: { warned },
        events: [
          {
            type: "message",
            role: "user",
            content: `${input.tool}: ${input.result}`,
          },
          {
            type: "message",
            role: "assistant",
            content: warned ? "warn" : "pass",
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

/** Shared vitest-evals suite options for injection scan evals. */
export function createInjectionScanEvals(testApp: () => AppContext) {
  return {
    harness: injectionScanHarness(testApp),
    // The harness checks the exact decision; no rubric judge.
    judges: [],
    judgeThreshold: null,
  } satisfies DescribeEvalOptions<
    InjectionScanInput,
    InjectionScanOutput,
    ReturnType<typeof injectionScanHarness>
  >;
}
