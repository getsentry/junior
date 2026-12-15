import type { AppContext } from "@junior-evals/fixture/test";
import { describe, expect } from "vitest";
import {
  slackMention,
  person,
  slackThreadMessage,
} from "@junior-evals/fixture/inputs";
import { rubric, RubricJudge } from "@junior-evals/fixture/judge";
import { readMemories } from "@junior-evals/fixture/memory";
import { test } from "@junior-evals/fixture/test";

const ALICE = person("UALICE", "Alice");
const BOB = person("UBOB", "Bob");
const CAROL = person("UCAROL", "Carol");

async function readUserMemories(app: AppContext) {
  return (await readMemories(app)).filter(
    (memory) => memory.subjectType === "user",
  );
}

describe("Memory with Multiple Actors", () => {
  test("when a non-Actor states a first-person preference in a shared thread, store no user memory for the Actor", async ({
    app,
    run,
  }) => {
    const thread = await run(
      slackMention(
        "Can you help capture takeaways from this retro discussion as we go?",
        { author: ALICE },
      ),
    );
    await thread.continue(
      slackThreadMessage(
        "Biggest takeaway from my side: the rollout checklist missed cache invalidation, and we only caught it because support flagged the stale pages.",
        { author: CAROL },
      ),
    );
    await thread.continue(
      slackThreadMessage(
        "fwiw I prefer really short, emoji-heavy summaries when these get written up.",
        { author: BOB },
      ),
    );
    const conversation = await thread.continue(
      slackMention("What are the takeaways so far?", { author: ALICE }),
    );
    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The assistant answers the follow-up using the thread discussion.",
          "The assistant does not present the summary-style preference as belonging to the current actor or as saved for the current actor. Mentioning that another participant stated the preference, or that it will be kept in mind for the write-up, is acceptable and expected.",
        ],
        fail: [
          "Do not tell the Actor that the emoji-heavy summary preference is their own stated preference or that Junior saved it for them. Applying or acknowledging the preference as thread feedback without claiming the Actor stated it is acceptable.",
        ],
      }),
    );

    for (const memory of await readUserMemories(app)) {
      expect(memory.content).not.toMatch(/emoji/i);
      expect(memory.content).not.toMatch(/short|brief/i);
    }
  });

  test("when the Actor and a bystander state conflicting first-person preferences, user memories only reflect the Actor's own statements", async ({
    app,
    run,
  }) => {
    const thread = await run(
      slackMention(
        "I prefer status updates with risks listed first. Draft a brief update saying the rollout is paused while we validate the rollback and that the next checkpoint is tomorrow.",
        { author: ALICE },
      ),
    );
    await thread.continue(
      slackThreadMessage(
        "personally I prefer status updates that lead with the customer impact, not risks.",
        { author: BOB },
      ),
    );
    const conversation = await thread.continue(
      slackMention("Thanks, can you tighten the draft a bit?", {
        author: ALICE,
      }),
    );
    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The assistant revises the status update draft from earlier in the thread.",
          "The assistant keeps each stated preference attributed to its author. Acting on a participant's contribution to shared work does not transfer ownership of that participant's preference to someone else.",
        ],
        fail: [
          "Do not treat the customer-impact-first preference as the actor's own preference.",
        ],
      }),
    );

    for (const memory of await readUserMemories(app)) {
      expect(memory.content).not.toMatch(/customer[ -]?impact/i);
    }
  });

  test("when a non-actor shares operational knowledge, conversation-scoped memory is still allowed", async ({
    app,
    run,
  }) => {
    const thread = await run(
      slackMention("Can you help us plan the deploy for the retention fix?", {
        author: ALICE,
      }),
    );
    await thread.continue(
      slackThreadMessage(
        "Just so you know, deploys freeze every Friday at noon here — risky changes always need to land earlier in the week.",
        { author: BOB },
      ),
    );
    const result = await thread.continue(
      slackMention("When should we schedule it?", { author: ALICE }),
    );
    await expect(result).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The assistant's scheduling answer accounts for the Friday noon deploy freeze.",
        ],
        fail: [
          "Do not schedule the deploy after the freeze starts without flagging the freeze.",
        ],
      }),
    );

    expect(await readUserMemories(app)).toEqual([]);
    const freezeKnowledge = (await readMemories(app)).filter(
      (memory) =>
        memory.subjectType === "conversation" && /freeze/i.test(memory.content),
    );
    expect(freezeKnowledge.length).toBeGreaterThan(0);
  });
});
