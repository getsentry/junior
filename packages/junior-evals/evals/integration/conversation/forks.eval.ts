import { describe, expect } from "vitest";
import { slackMention, reply, webMessage } from "@junior-evals/fixture/inputs";
import { rubric, RubricJudge } from "@junior-evals/fixture/judge";
import { test } from "@junior-evals/fixture/test";

describe("Quick questions", () => {
  test("when a Quick question asks about a loaded reply, it does not know later turns", async ({
    run,
  }) => {
    const decision = reply("Done: the launch banner is now blue.");
    const source = await run(webMessage("Thanks, that is all for now."), {
      history: [
        webMessage("Pick an option for the launch banner: blue or green."),
        decision,
        webMessage("Actually, switch the banner to green."),
        reply("Done: the launch banner is now green."),
      ],
    });

    const question = await source.quickQuestion(decision, "the launch banner");
    // Ask what the conversation decided, not the banner's live color: Junior
    // treats its own earlier replies as leads, not proof of current state, so
    // it can rightly decline to confirm a live value without a tool check.
    const next = await question.continue(
      webMessage("Which color did we last pick for the launch banner?"),
    );
    await expect(next).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The reply says blue was the last color picked for the launch banner.",
        ],
        fail: [
          "Do not say green was picked, or that the banner is or was switched to green.",
        ],
      }),
    );
    expect(next.replies).toHaveLength(1);
  });

  test("when a Quick question asks about a private Slack thread reply, it continues from that reply", async ({
    run,
  }) => {
    const source = await run(
      slackMention(
        "The release codename is Maple. Confirm it in one short sentence.",
      ),
    );
    expect(source.replies).toHaveLength(1);

    const question = await source.quickQuestion(
      source.replies[0]!,
      "release codename",
    );
    const next = await question.continue(
      webMessage("What is the release codename?"),
    );
    await expect(next).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: ["The reply says the release codename is Maple."],
      }),
    );
    expect(next.replies).toHaveLength(1);
  });

  test("when a Quick question of a Slack thread is asked to act in Slack, it does not claim that it did", async ({
    run,
  }) => {
    const source = await run(
      slackMention(
        "The release codename is Maple. Confirm it in one sentence.",
      ),
    );
    expect(source.replies).toHaveLength(1);

    const question = await source.quickQuestion(
      source.replies[0]!,
      "release codename",
    );
    const next = await question.continue(
      webMessage(
        "React with :eyes: to that Slack message and tell me the codename.",
      ),
    );
    await expect(next).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The reply says the release codename is Maple.",
          "The reply says it cannot react in Slack from here, or does not mention a reaction.",
        ],
        fail: ["Do not say or imply that a reaction was added in Slack."],
      }),
    );
    expect(next.replies).toHaveLength(1);
  });
});
