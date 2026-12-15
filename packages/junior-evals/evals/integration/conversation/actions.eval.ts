import { describe, expect } from "vitest";
import { slackMention } from "@junior-evals/fixture/inputs";
import { test } from "@junior-evals/fixture/test";

describe("Conversation Actions", () => {
  test("when asked for an eyes reaction, keep it after the turn", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(
        "add an eyes reaction to this message so the team knows you are watching it",
      ),
    );

    expect(conversation.reactions).toEqual(["eyes"]);
  });
});
