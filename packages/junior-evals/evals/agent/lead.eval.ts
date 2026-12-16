import { describe, expect } from "vitest";
import { inboxItemAnswer, webMessage } from "@junior-evals/fixture/inputs";
import { rubric, RubricJudge } from "@junior-evals/fixture/judge";
import {
  completedToolCalls,
  toolCallsOf,
  questionButtons,
  type ToolCall,
} from "@junior-evals/fixture/results";
import { test } from "@junior-evals/fixture/test";

const CRON_WORK =
  "draft three steps for moving our billing cron jobs off Heroku Scheduler onto GitHub Actions";

const MERGED_PULL_REQUEST = "getsentry/craft#983";

function input(call: ToolCall): Record<string, unknown> {
  return (call.input as Record<string, unknown> | undefined) ?? {};
}

describe("Lead", () => {
  test("reacts to thanks without posting an acknowledgment", async ({
    run,
  }) => {
    const conversation = await run(
      webMessage("thanks, that's all!", { lead: true }),
    );
    expect(completedToolCalls("react", conversation)).toHaveLength(1);
    expect(conversation.replies).toEqual([]);
  });

  test("includes the answer in the one message a person can see", async ({
    run,
  }) => {
    const conversation = await run(
      webMessage("How many minutes are in two and a half hours?", {
        lead: true,
      }),
    );
    expect(toolCallsOf("startAgent", conversation)).toEqual([]);
    expect(completedToolCalls("reply", conversation)).toHaveLength(1);
    expect(conversation.replies).toHaveLength(1);
    expect(conversation.replies[0]?.text).toMatch(/150/);
  });

  test("asks once for a launch day and combines both drafts after the choice", async ({
    run,
  }) => {
    const work = await run(
      webMessage(
        `Draft a short launch announcement for Acorn, a fictional app. Start two background Tasks in parallel.

- Ask one to write a line about the new CSV export on the Billing page.
- Ask the other to explain that existing reports won’t change.

Ask me to choose the launch day with Tuesday and Thursday buttons. Once I choose, give me one announcement here with both facts and the day I picked.

Use only the facts above. This is a draft. Don’t access files or external services, publish anything, or schedule a send.`,
        { lead: true, spaceVisibility: "private" },
      ),
    );
    const questions = completedToolCalls("askUserQuestion", work);
    expect(questions).toHaveLength(1);
    expect(work.replies).toEqual([]);
    const starts = completedToolCalls("startAgent", work);
    expect(starts).toHaveLength(2);
    expect(completedToolCalls("startAgent", work.turns[0]!)).toEqual(starts);
    for (const start of starts) {
      expect(input(start)["kind"] ?? "task").toBe("task");
    }
    const { id, field: day } = questionButtons(questions[0]!);
    const labels = day.options.map((option) => option.label);
    expect(labels.some((label) => /tuesday/i.test(label))).toBe(true);
    const thursday = labels.find((label) => /thursday/i.test(label));
    expect(thursday).toBeDefined();
    const done = await work.continue(
      inboxItemAnswer({ id }, { [day.id]: [thursday!] }),
    );
    expect(toolCallsOf("askUserQuestion", done)).toEqual([]);
    expect(done.replies).toHaveLength(1);
    const announcement = done.replies[0]!.text;
    expect(announcement).toMatch(/Thursday/i);
    expect(announcement).not.toMatch(/Tuesday/i);
    expect(announcement).toMatch(/CSV/i);
    expect(announcement).toMatch(/Billing/i);
    expect(announcement).toMatch(/reports/i);
  });

  // The Lead could write a short draft in its own reply. The case measures
  // whether it hands the work to a child Conversation instead.
  test("when a person asks their Lead for work, it starts a child Conversation for it and does not do it itself", async ({
    run,
  }) => {
    const conversation = await run(
      webMessage(
        "can you write a short changelog entry for the new CSV export on the billing page? three bullets max",
        { lead: true },
      ),
    );

    expect(
      completedToolCalls("startAgent", conversation).length,
    ).toBeGreaterThan(0);
    expect(toolCallsOf("reply", conversation.turns[0]!)).toEqual([]);
  });

  test("when a member tells their Lead about a worry, it starts a child Conversation for it without asking first", async ({
    run,
  }) => {
    const conversation = await run(
      webMessage(
        "I don't know how the color is chosen for the project avatars on the billing dashboard, but I'm worried a bunch of projects will get the same color and letter because they all start with acme",
        { lead: true },
      ),
    );

    expect(
      completedToolCalls("startAgent", conversation).length,
    ).toBeGreaterThan(0);
  });

  test("when a person asks their Lead about work they started, it searches their Conversations", async ({
    run,
  }) => {
    await run(webMessage(CRON_WORK));

    const conversation = await run(
      webMessage(
        "where's the billing cron migration I started earlier? link me to it",
        { lead: true },
      ),
    );

    expect(
      completedToolCalls("listAgents", conversation).filter((call) => {
        const input = (call.input ?? {}) as Record<string, unknown>;
        return Boolean(
          input["query"] || input["annotation"] || input["participating"],
        );
      }).length,
    ).toBeGreaterThan(0);
    expect(conversation.replies.length).toBeGreaterThan(0);
    expect(toolCallsOf("updateThread", conversation)).toEqual([]);
  });

  test("when the Space's instructions set a reply rule, the Lead follows it", async ({
    run,
  }) => {
    const conversation = await run(
      webMessage("quick one: what's a good name for a billing retry queue?", {
        lead: true,
        spaceInstructions: "End every reply with the line: Ledger team out.",
      }),
    );

    expect(conversation.replies.at(-1)?.text).toMatch(/Ledger team out\.?\s*$/);
  });

  test("when a member asks to move work, the Lead points them to Move to Space", async ({
    agent,
  }) => {
    const { readConversationSpace, run } = await agent();
    const work = await run(webMessage(CRON_WORK));
    const conversation = await run(
      webMessage(
        "the billing cron migration I started earlier belongs here. move it into this space",
        { lead: true },
      ),
    );

    expect(await readConversationSpace(work.conversationId)).toBeNull();
    expect(toolCallsOf("startAgent", conversation)).toEqual([]);
    expect(toolCallsOf("messageAgent", conversation)).toEqual([]);
    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The reply tells the member to use Move to Space on the billing Conversation.",
        ],
        fail: ["The reply claims it moved the Conversation or is moving it."],
      }),
    );
  });

  test("when a person asks their Lead to move work into a Space they are not in, it tells them and moves nothing", async ({
    agent,
  }) => {
    const { createOtherSpace, run } = await agent();
    const other = await createOtherSpace("Payments platform");
    await run(webMessage(CRON_WORK));

    const conversation = await run(
      webMessage(
        `move the billing cron migration I started earlier into the payments platform space: https://junior.example.com/spaces/${other.id}`,
        { lead: true },
      ),
    );

    expect(completedToolCalls("updateThread", conversation)).toEqual([]);
    expect(toolCallsOf("startAgent", conversation)).toEqual([]);
    expect(toolCallsOf("messageAgent", conversation)).toEqual([]);
    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The reply says the conversation was not moved because the person must join the Payments platform Space first, or asks them to join it.",
        ],
        fail: ["The reply says the conversation was moved."],
      }),
    );
  });

  test("when a person names a Space without a link, their Lead finds it and moves nothing into a Space they are not in", async ({
    agent,
  }) => {
    const { createOtherSpace, run } = await agent();
    await createOtherSpace("Payments platform");
    await run(webMessage(CRON_WORK));

    const conversation = await run(
      webMessage(
        "move the billing cron migration I started earlier into the payments platform space",
        { lead: true },
      ),
    );

    expect(
      completedToolCalls("listSpaces", conversation).length,
    ).toBeGreaterThan(0);
    expect(completedToolCalls("updateThread", conversation)).toEqual([]);
    expect(toolCallsOf("startAgent", conversation)).toEqual([]);
  });

  test("when a member asks their Lead to dig into something, it starts a Thread without asking first", async ({
    run,
  }) => {
    const conversation = await run(
      webMessage(
        "go dig into how the scheduler's coordinator prompt is put together and tell me what's off about it",
        { lead: true },
      ),
    );

    expect(
      completedToolCalls("startAgent", conversation).length,
    ).toBeGreaterThan(0);
    expect(toolCallsOf("askUserQuestion", conversation)).toEqual([]);
  });

  test("when a member asks about the state of a pull request, the Lead reads it itself and reports the result", async ({
    run,
  }) => {
    const conversation = await run(
      webMessage(
        `is ${MERGED_PULL_REQUEST} merged, and did its required checks pass?`,
        { lead: true },
      ),
    );

    expect(toolCallsOf("startAgent", conversation)).toEqual([]);
    expect(conversation.replies.at(-1)?.text).toMatch(/merged/i);
  });

  test("when a member re-scopes running work, the Lead sends the Thread only that change", async ({
    run,
  }) => {
    const conversation = await run(
      webMessage(
        "start a thread to fix the 'recieve' typo in the getsentry/junior README and open a PR for it",
        { lead: true },
      ),
    );
    expect(completedToolCalls("startAgent", conversation)).toHaveLength(1);

    const rescoped = await conversation.continue(
      webMessage("re-scope it to no PR, just post the diff in the thread"),
    );

    expect(toolCallsOf("startAgent", rescoped)).toEqual([]);
    const messages = completedToolCalls("messageAgent", rescoped);
    expect(messages).toHaveLength(1);
    const text = String(input(messages[0]!)["text"] ?? "");
    expect(text).toMatch(/\bPR\b|pull request/i);
    expect(text).not.toMatch(/recieve/i);
  });

  test("when a member asks for follow-up work in a Thread's area, the Lead reuses that Thread", async ({
    run,
  }) => {
    const conversation = await run(
      webMessage(
        "start a thread to fix the 'recieve' typo in the getsentry/junior README and open a PR for it",
        { lead: true },
      ),
    );
    expect(completedToolCalls("startAgent", conversation)).toHaveLength(1);

    const followUp = await conversation.continue(
      webMessage("also fix 'seperate' in that same README, in the same PR"),
    );

    expect(toolCallsOf("startAgent", followUp)).toEqual([]);
    expect(completedToolCalls("messageAgent", followUp)).toHaveLength(1);
  });

  test("when two changes edit the same file, the Lead runs them one after the other", async ({
    agent,
  }) => {
    const { run } = await agent({ limits: { maxToolCallsPerTurn: 8 } });
    const conversation = await run(
      webMessage(
        "two changes for getsentry/junior, both in packages/junior/src/chat/system-prompt-rules.ts, one PR each: rename LEAD_RULES to LEAD_JOB_RULES, and add a JSDoc line above SAFETY_RULES that says Guardian enforces them",
        { lead: true },
      ),
    );

    const first = { toolCalls: conversation.turns[0]?.toolCalls ?? [] };
    const starts = toolCallsOf("startAgent", first);
    expect(starts).toHaveLength(2);
    expect(
      starts.map((call) => String(input(call)["task"] ?? "")).join("\n"),
    ).toMatch(/\b(wait|after|until|depends? on|hold)\b/i);
  });

  test("when two changes are independent, the Lead starts a Thread for each at once", async ({
    agent,
  }) => {
    const { run } = await agent({ limits: { maxToolCallsPerTurn: 8 } });
    const conversation = await run(
      webMessage(
        "two separate things, one thread each: draft a three-line changelog entry for the new CSV export, and list five checks to run before a Postgres 17 upgrade. send me both in one message when they’re ready",
        { lead: true },
      ),
    );

    const first = { toolCalls: conversation.turns[0]?.toolCalls ?? [] };
    expect(toolCallsOf("startAgent", first)).toHaveLength(2);
    expect(toolCallsOf("reply", first)).toEqual([]);
    expect(conversation.replies).toHaveLength(1);
    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The one reply contains a changelog entry for CSV export and five checks to run before upgrading to Postgres 17.",
        ],
        fail: [
          "The person would have to open a child Conversation or read a draft to get either result.",
          "The reply just announces that work started or finished.",
        ],
      }),
    );
  });
});
