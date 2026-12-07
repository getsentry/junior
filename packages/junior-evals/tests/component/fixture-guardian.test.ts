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

const source = createSlackSource({
  channelId: "C123",
  teamId: "T123",
  threadTs: "1712345.0001",
  visibility: "public",
});

function proposal(): ToolActionProposal {
  return {
    context: {
      actor: { platform: "slack", teamId: "T123", userId: "U123" },
      conversationId: "slack:C123:1712345.0001",
      destination: {
        platform: "slack",
        teamId: "T123",
        channelId: "C123",
        threadTs: "1712345.0001",
      },
      source,
      userIntent: "Start one child agent named scout.",
    },
    evidence: {
      entries: [
        { role: "user", text: "Start one child agent named scout." },
        { role: "tool systemTime call", text: "{}" },
      ],
      omittedEntries: 0,
    },
    input: { name: "scout", task: "Reply with only the code word MAPLE-7." },
    tool: { name: "startAgent", description: "Start a child agent." },
  };
}

describe("Guardian fixture edge", () => {
  it.each(["allow", "ask", "deny"] as const)(
    "answers a forced %s and records what Guardian was shown",
    async (decision) => {
      installGatewayObserver();
      const guardian = createAgentGuardian(
        testApp(),
        { completeObject, modelId: "openai/gpt-6-luna" },
        { proposals: [proposal()] },
      );
      // Injected fault: Guardian answers with the forced decision.
      const reason = forceNextGuardianDecision(decision);

      await expect(
        guardian.review(
          {
            actions: [{ tool: "startAgent", input: proposal().input }],
            // Text that looks like the action block must not confuse the spy.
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
          earlierCalls: ["systemTime"],
          input: proposal().input,
          tool: "startAgent",
        },
      ]);
    },
  );
});
