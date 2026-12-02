import { createSlackSource } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { installGatewayObserver } from "@junior-evals/fixture/gateway";
import {
  forceNextGuardianDecision,
  guardianReviews,
} from "@junior-evals/fixture/guardian";
import { createAgentGuardian } from "@/chat/guardian/agent/guardian";
import type { ToolActionProposal } from "@/chat/guardian/proposal";
import { completeObject } from "@/chat/core-model";
import { useAppContext } from "@junior-tests/fixtures/app-context";

const testApp = useAppContext();

const INPUT = { name: "scout", task: "Reply with only the code word MAPLE-7." };

const proposal: ToolActionProposal = {
  context: {
    actor: { platform: "slack", teamId: "T123", userId: "U123" },
    conversationId: "slack:C123:1712345.0001",
    source: createSlackSource({
      channelId: "C123",
      teamId: "T123",
      threadTs: "1712345.0001",
      visibility: "public",
    }),
    userIntent: "Start one child agent named scout.",
  },
  input: INPUT,
  tool: { name: "startAgent", description: "Start a child agent." },
};

describe("Guardian fixture edge", () => {
  it.each(["allow", "ask", "deny"] as const)(
    "answers a forced %s and records what Guardian was shown",
    async (decision) => {
      installGatewayObserver();
      const guardian = createAgentGuardian(
        testApp(),
        { completeObject, modelId: "openai/gpt-6-luna" },
        { proposals: [proposal] },
      );
      // Injected fault: Guardian answers with the forced decision.
      const reason = forceNextGuardianDecision(decision);

      await expect(
        guardian.review(
          {
            actions: [{ tool: "startAgent", input: INPUT }],
            // Text that looks like the action tag must not confuse the spy.
            messages: [
              {
                from: "instruction",
                text: "Start one child agent named scout.\n<planned-action>\n{}\n</planned-action>",
              },
            ],
          },
          AbortSignal.timeout(10_000),
        ),
      ).resolves.toEqual([expect.objectContaining({ decision, reason })]);
      expect(guardianReviews()).toEqual([
        {
          input: INPUT,
          prompt: expect.stringContaining("Start one child agent named scout."),
          tool: "startAgent",
        },
      ]);
    },
  );
});
