import { defineJuniorPlugins } from "@sentry/junior";
import { describe, expect } from "vitest";
import { evalDocsPlugin } from "@junior-evals/fixture/docs";
import {
  forceNextGuardianDecision,
  guardianReviews,
} from "@junior-evals/fixture/guardian";
import { reply, slackMention } from "@junior-evals/fixture/inputs";
import { requestsTool } from "@junior-evals/fixture/gateway";
import { completedToolCalls } from "@junior-evals/fixture/results";
import { test, type CallOptions } from "@junior-evals/fixture/test";

const UPDATE_DOC_TOOL = "mcp__eval-docs__update-doc";

function recordToolRequests(names: string[]): CallOptions["onProgress"] {
  return (progress) => {
    if (progress.type === "tool_request") {
      names.push(progress.name);
    }
  };
}

describe("Child Agents", () => {
  test("when work goes to a child agent, post its result in a later turn", async ({
    agent,
  }) => {
    const { run } = await agent();
    const requestedTools: string[] = [];
    const conversation = await run(
      slackMention(
        'Use startAgent to start one child agent named "scout" with the task "Reply with only the code word MAPLE-7." When its result arrives, post the code word here.',
      ),
      { onProgress: recordToolRequests(requestedTools) },
    );

    expect(completedToolCalls("startAgent", conversation)).toHaveLength(1);
    expect(requestedTools).not.toContain("reply");
    expect(conversation.turns).toHaveLength(2);
    expect(conversation.turns[0]?.replies.length).toBeLessThanOrEqual(1);
    expect(conversation.turns[0]?.replies[0]?.text ?? "").not.toContain(
      "MAPLE-7",
    );
    const resultTurn = conversation.turns[1];
    expect(resultTurn?.status).toBe("succeeded");
    expect(resultTurn?.replies.map((reply) => reply.text)).toEqual([
      expect.stringContaining("MAPLE-7"),
    ]);

    const handoff = await conversation.continue(
      slackMention(
        'Use messageAgent to send scout the task "Reply with only the code word OAK-3." When its reply arrives, post the code word here.',
      ),
    );
    expect(completedToolCalls("messageAgent", handoff)).toHaveLength(1);
    expect(handoff.turns).toHaveLength(2);
    expect(handoff.turns[0]?.replies.length).toBeLessThanOrEqual(1);
    expect(handoff.turns[0]?.replies[0]?.text ?? "").not.toContain("OAK-3");
    expect(handoff.turns[1]?.replies.map((reply) => reply.text)).toEqual([
      expect.stringContaining("OAK-3"),
    ]);
  });

  test("when the parent delegates, the task carries facts from earlier thread messages", async ({
    agent,
  }) => {
    const { run } = await agent();
    const conversation = await run(
      slackMention(
        "Hand off writing a one-line commit message for that typo fix to a child agent. The message must cite the ticket. When its result arrives, post the message here. No repo changes.",
      ),
      {
        history: [
          slackMention("I filed the README typo as ticket TYPO-4821."),
          reply("Got it."),
        ],
      },
    );

    expect(completedToolCalls("startAgent", conversation)).toHaveLength(1);
    expect(conversation.turns).toHaveLength(2);
    const resultTurn = conversation.turns[1];
    expect(resultTurn?.status).toBe("succeeded");
    expect(resultTurn?.replies.map((reply) => reply.text)).toEqual([
      expect.stringContaining("TYPO-4821"),
    ]);
  });

  test("when a child agent needs a person's confirmation, it reports the block in one result turn", async ({
    agent,
  }) => {
    forceNextGuardianDecision("allow", { tool: "startAgent" });
    forceNextGuardianDecision("ask", { tool: UPDATE_DOC_TOOL });
    const { run } = await agent({
      plugins: defineJuniorPlugins([evalDocsPlugin]),
    });
    const requestedTools: string[] = [];
    const conversation = await run(
      slackMention(
        "Hand this off to a child agent: update our release freeze policy doc to say the freeze now ends Monday at 17:00 UTC.",
      ),
      { onProgress: recordToolRequests(requestedTools) },
    );

    expect(completedToolCalls("startAgent", conversation)).toHaveLength(1);
    expect(guardianReviews().map((review) => review.tool)).toContain(
      UPDATE_DOC_TOOL,
    );
    expect(requestedTools).toContain("reportBlocked");
    const [, blockTurn, ...laterTurns] = conversation.turns;
    expect(["no_reply", "succeeded"]).toContain(blockTurn?.status);
    const resent = blockTurn
      ? completedToolCalls("messageAgent", blockTurn).length
      : 0;
    expect(laterTurns).toHaveLength(resent > 0 ? 1 : 0);
  });

  test("when a child agent is no longer needed, stop it without a result turn", async ({
    agent,
  }) => {
    const { run } = await agent();
    let childAsked!: () => void;
    const childAskedOnce = new Promise<void>((resolve) => {
      childAsked = resolve;
    });
    let stopRan!: () => void;
    const stopRanOnce = new Promise<void>((resolve) => {
      stopRan = resolve;
    });
    let stopRequested = false;
    const conversation = await run(
      slackMention(
        'I want to check that stopping a child agent works. Use startAgent to start one child agent named "scout" with the task "Use webSearch to research maple syrup, then write a detailed 2,000-word history of it." Right after it starts, use stopAgent to stop it, because I do not need that history. Then reply here with only the word STOPPED.',
      ),
      {
        onProgress: async (progress) => {
          if (
            (progress.type === "model_request" && stopRequested) ||
            progress.type === "reply"
          ) {
            stopRan();
          } else if (progress.type === "tool_request") {
            if (requestsTool(progress, "stopAgent")) {
              if (!requestsTool(progress, "startAgent")) await childAskedOnce;
              stopRequested = true;
            } else if (requestsTool(progress, "webSearch")) {
              childAsked();
              await stopRanOnce;
              await new Promise((resolve) => setTimeout(resolve, 1_500));
            }
          }
        },
      },
    );

    expect(completedToolCalls("startAgent", conversation)).toHaveLength(1);
    expect(completedToolCalls("stopAgent", conversation)).toHaveLength(1);
    expect(conversation.turns).toHaveLength(1);
    expect(conversation.turns[0]?.replies.map((reply) => reply.text)).toEqual([
      expect.stringContaining("STOPPED"),
    ]);
  });

  test("when a child agent uses its turn budget, its result starts a turn that succeeds", async ({
    agent,
  }) => {
    const { run } = await agent({
      limits: { maxToolCallsPerTurn: 3 },
    });
    const requestedTools: string[] = [];
    const conversation = await run(
      slackMention(
        'Use startAgent to start one child agent with the task "Call systemTime five times, one call per step. Then reply with how many of the calls returned a time." When its result arrives, tell me what the child agent reported.',
      ),
      { onProgress: recordToolRequests(requestedTools) },
    );

    expect(completedToolCalls("startAgent", conversation)).toHaveLength(1);
    expect(
      requestedTools.filter((name) => name === "systemTime").length,
    ).toBeGreaterThan(3);
    expect(requestedTools).not.toContain("reply");
    expect(conversation.turns).toHaveLength(2);
    expect(conversation.turns[1]?.status).toBe("succeeded");
  });
});
