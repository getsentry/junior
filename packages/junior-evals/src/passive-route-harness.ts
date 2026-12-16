import type { AppContext } from "@/app/context";
import { createJuniorRuntimeServices } from "@/chat/app/services";
import { mapBounded } from "@/fan-out";
import { SubscribedReplyReason } from "@/chat/services/subscribed-decision";
import {
  routeCaseInput,
  type RouteCase,
} from "@junior-tests/fixtures/passive-routing/cases";
import {
  attachHarnessRunToError,
  createHarness,
  normalizeHarnessRun,
  type DescribeEvalOptions,
  type HarnessResultLike,
  type JsonValue,
} from "vitest-evals";

interface PassiveRouteEvalOutput extends Record<string, JsonValue> {
  expected: string;
  passed: boolean;
  replies: number;
  routes: string[];
}

const RUNS = 5;
const MODEL_REASON = `${SubscribedReplyReason.PassiveRoute}:model`;

function passiveRouteHarness(testApp: () => AppContext) {
  return createHarness<RouteCase, PassiveRouteEvalOutput>({
    name: "passive-route",
    run: async ({ input }) => {
      const app = testApp();
      const { latest, messages } = routeCaseInput(input);
      const policy = createJuniorRuntimeServices(app).subscribedReplyPolicy;
      const results = await mapBounded(Array.from({ length: RUNS }), () =>
        policy({
          rawText: latest.text,
          text: latest.text,
          hasAttachments: latest.text === "",
          isExplicitMention: false,
          context: { conversationId: `slack:CEVAL:${input.id}` },
          route: { latest, messages },
        }),
      );
      const reasons = results.map((result) => result.reason);
      if (reasons.some((reason) => reason !== MODEL_REASON)) {
        throw new Error(
          `${input.id} did not reach the decision model: ${reasons.join(", ")}`,
        );
      }
      const replies = results.filter((result) => result.shouldReply).length;
      const passed =
        input.expect.route === "stay_quiet"
          ? replies === 0
          : replies * 2 > RUNS;
      const summary = `${input.id}: replied ${replies}/${RUNS}; expected ${input.expect.route}.`;
      const result: HarnessResultLike<PassiveRouteEvalOutput> = {
        output: {
          expected: input.expect.route,
          passed,
          replies,
          routes: results.map((each) =>
            each.shouldReply ? "reply" : "stay_quiet",
          ),
        },
        events: [
          { type: "message", role: "user", content: latest.text },
          { type: "message", role: "assistant", content: summary },
        ],
        usage: {
          provider: "vercel-ai-gateway",
          model: app.config.bot.decisionModelId,
        },
      };
      if (!passed) {
        throw attachHarnessRunToError(
          new Error(summary),
          normalizeHarnessRun(input, result),
        );
      }
      return result;
    },
  });
}

export function createPassiveRouteEvals(testApp: () => AppContext) {
  return {
    harness: passiveRouteHarness(testApp),
    judges: [],
    judgeThreshold: null,
  } satisfies DescribeEvalOptions<
    RouteCase,
    PassiveRouteEvalOutput,
    ReturnType<typeof passiveRouteHarness>
  >;
}
