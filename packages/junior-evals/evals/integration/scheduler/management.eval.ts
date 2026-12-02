import { describe, expect } from "vitest";
import { slackMention } from "@junior-evals/fixture/inputs";
import {
  insertScheduledAutomation,
  slackChannel,
} from "@junior-evals/fixture/insert";
import { rubric, RubricJudge } from "@junior-evals/fixture/judge";
import { completedToolCalls } from "@junior-evals/fixture/results";
import { test } from "@junior-evals/fixture/test";

const alice = {
  fullName: "Alice Example",
  userId: "UALICE",
  userName: "alice",
};

describe("Schedule Management", () => {
  test("when asked to reschedule an existing task, replace its cadence", async ({
    app,
    run,
  }) => {
    const channel = slackChannel();
    await insertScheduledAutomation(app, {
      createdBy: alice,
      credentialMode: "system",
      destination: channel,
      task: "Post a planning reminder in this channel.",
    });

    const proposal = await run(
      slackMention(
        "prepare to change the scheduled planning reminder to Tuesdays at 10am Pacific, but ask me before applying the change.",
        { author: alice, channel },
      ),
    );
    const confirmation = await proposal.continue(
      slackMention("Yes, apply that schedule change now.", { author: alice }),
    );
    await expect(confirmation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "After the requested confirmation, the reply confirms that the scheduled automation now runs every Tuesday at 10am Pacific.",
        ],
        fail: [
          "Do not claim the task still runs on Monday at 9am.",
          "Do not ask for another confirmation after the user says to apply the change.",
        ],
      }),
    );

    expect(
      completedToolCalls("createAutomation", proposal, confirmation),
    ).toEqual([]);
    const updates = completedToolCalls(
      "updateAutomation",
      proposal,
      confirmation,
    );
    expect(updates).toContainEqual(
      expect.objectContaining({
        input: expect.objectContaining({
          trigger: expect.objectContaining({
            schedule: expect.objectContaining({
              kind: "recurring",
              frequency: "weekly",
              time: "10:00",
              weekdays: ["tuesday"],
            }),
          }),
        }),
      }),
    );
    for (const update of updates) {
      expect(update.input).not.toHaveProperty("nextRunAt");
    }
  });

  test("when a requester who did not create a reminder adds themselves, name them with their mention", async ({
    app,
    run,
  }) => {
    const channel = slackChannel();
    await insertScheduledAutomation(app, {
      createdBy: alice,
      credentialMode: "system",
      destination: channel,
      task: "Post a planning reminder in this channel.",
    });

    const conversation = await run(
      slackMention(
        "change the scheduled planning reminder now so it also reminds me to bring the agenda.",
        { channel },
      ),
    );

    const updates = completedToolCalls("updateAutomation", conversation);
    expect(updates).toHaveLength(1);
    // Each run reads "me" and "the Automation creator" as Alice.
    const { instruction } = updates[0]!.input as { instruction?: string };
    expect(instruction).toContain("<@U0TEST>");
    expect(instruction).not.toMatch(/\b(?:me|my)\b/i);
    expect(instruction).not.toMatch(/\bAutomation creator\b/i);
  });
});
