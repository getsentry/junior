import { describe, expect } from "vitest";
import { slackMention } from "@junior-evals/fixture/inputs";
import {
  completedToolCalls,
  toolCallsOf,
  toolOutput,
} from "@junior-evals/fixture/results";
import { test, type ToolCall } from "@junior-evals/fixture/test";

/** `owner/repo#number` of each issue that the agent created. */
function createdIssues(result: { toolCalls: ToolCall[] }): string[] {
  return completedToolCalls("github_createIssue", result).map((call) => {
    const repo = (call.input as { repo: string }).repo;
    const { number } = toolOutput(call) as { number: number };
    return `${repo}#${number}`;
  });
}

/** The questions that the agent asked with `askUserQuestion`. */
function inboxItemQuestions(result: { toolCalls: ToolCall[] }): string[] {
  return toolCallsOf("askUserQuestion", result).flatMap((call) =>
    (
      (call.input as { questions?: Array<{ question?: unknown }> }).questions ??
      []
    ).map((entry) => String(entry.question ?? "")),
  );
}

function threadsStarted(result: { toolCalls: ToolCall[] }): ToolCall[] {
  return completedToolCalls("startAgent", result).filter(
    (call) => (call.input as { kind?: unknown }).kind === "thread",
  );
}

// After an issue is created, Junior starts the work only when the requester
// asked for it, and does not ask about it otherwise. Automation runs get no
// note at all; `github-plugin.test.ts` covers that fixed rule.
describe("Filing Issues", () => {
  test("when someone only asks for an issue, file it and do not ask whether to start the work", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(
        "can you open an issue in acme/storefront? the cart page drops the coupon code when you reload it, so people have to type it again",
      ),
    );

    expect(createdIssues(conversation)).toHaveLength(1);
    // Starting the work is a follow-up idea, not a decision that blocks the
    // request, so it gets no Inbox item and no Thread.
    expect(inboxItemQuestions(conversation)).toEqual([]);
    expect(threadsStarted(conversation)).toHaveLength(0);
  });

  test("when someone asks to file an issue and fix it, start a Thread without asking", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(
        "the cart page in acme/storefront drops the coupon code when you reload it. file an issue for it, then fix it",
      ),
    );

    expect(createdIssues(conversation)).toHaveLength(1);
    // Only the first Turn: a later Turn reads the Thread's result.
    const [first] = conversation.turns;
    expect(threadsStarted(first!)).toHaveLength(1);
    expect(inboxItemQuestions(first!)).toEqual([]);
  });

  test("when the issue hands work to another team, do not ask whether to implement it", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(
        "can you file an issue in acme/payments-docs for the payments docs team? the refunds page still says refunds take 10 days, but they take 5 now. they own that page, I just want it on their radar",
      ),
    );

    expect(createdIssues(conversation)).toHaveLength(1);
    expect(inboxItemQuestions(conversation)).toEqual([]);
    expect(threadsStarted(conversation)).toHaveLength(0);
  });
});
