import { describeEval } from "vitest-evals";
import {
  passiveRouteEvals,
  type ThreadLine,
} from "../../src/passive-route-harness";

// Most cases are a message from Sam, who asked the assistant for help in the
// thread, posted with no other person's message after the assistant's latest
// one. The harness checks that the decision model, not a fixed rule, decides
// every case.
const SAM = { id: "USAM", name: "Sam" };

function exchange(request: string, answer: string): ThreadLine[] {
  return [{ author: SAM, mention: true, text: request }, { text: answer }];
}

function fromSam(text: string) {
  return { author: SAM, text };
}

const DEPLOY_FAILURE = exchange(
  "Why did the billing deploy fail?",
  "The deploy failed because the migration timed out waiting for a lock on the `invoices` table. The nightly vacuum job held the lock.",
);

const WEBHOOK_FAILURE = exchange(
  "Why are refund webhooks failing?",
  "The refund webhooks fail signature checks. The payments team rotated the signing secret yesterday, and our config still has the old one. Want me to open a PR that reads the secret from the new vault path?",
);

describeEval("Passive Reply Routing", passiveRouteEvals, (it) => {
  it("when the person vents about the problem, stay quiet", async ({ run }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam(
        "ugh. this table has bitten us three times this month, I'm so tired of it",
      ),
      expected: "quiet",
    });
  });

  it("when the person thanks the assistant at length, stay quiet", async ({
    run,
  }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam(
        "thank you so much, that saved me an hour of digging through logs 🙏",
      ),
      expected: "quiet",
    });
  });

  it("when the person only laughs or reacts, stay quiet", async ({ run }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam("haha 😅"),
      expected: "quiet",
    });
  });

  it("when the person is sarcastic, stay quiet", async ({ run }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam("wow, the vacuum job. what a total surprise."),
      expected: "quiet",
    });
  });

  it("when the person asks a coworker by plain name, stay quiet", async ({
    run,
  }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam(
        "Priya, can you move the vacuum job to a later window tonight?",
      ),
      expected: "quiet",
    });
  });

  it("when the person thinks out loud, stay quiet", async ({ run }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam(
        "hmm ok, so I probably need to split the migration. let me think about it over lunch",
      ),
      expected: "quiet",
    });
  });

  it("when the person pastes a link for the record, stay quiet", async ({
    run,
  }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam(
        "for the record, incident doc is here: https://www.notion.so/inc-4821",
      ),
      expected: "quiet",
    });
  });

  it("when the person says they will contact another team, stay quiet", async ({
    run,
  }) => {
    await run({
      thread: WEBHOOK_FAILURE,
      latest: fromSam("ok, I'll ping payments about it"),
      expected: "quiet",
    });
  });

  it("when the person posts a status update for the room, stay quiet", async ({
    run,
  }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam(
        "heads up all: the deploy is rolled back and invoice errors are back to normal",
      ),
      expected: "quiet",
    });
  });

  it("when the person posts a burst of status messages, stay quiet", async ({
    run,
  }) => {
    await run({
      thread: [
        ...DEPLOY_FAILURE,
        fromSam("ok, paused the vacuum job"),
        fromSam("re-running the deploy now"),
      ],
      latest: fromSam("will post here once it's green"),
      expected: "quiet",
    });
  });

  it("when the person comments on a watch update, stay quiet", async ({
    run,
  }) => {
    await run({
      thread: [
        ...exchange(
          "Watch CI on the billing PR and tell me when it finishes.",
          "I'll post here when CI on the billing PR finishes.",
        ),
        {
          text: "CI on the billing PR failed: 2 tests in `test_invoices.py` timed out.",
        },
      ],
      latest: fromSam("classic. third red run on those tests today 🙃"),
      expected: "quiet",
    });
  });

  it("when the person puts off the assistant's offer, stay quiet", async ({
    run,
  }) => {
    await run({
      thread: WEBHOOK_FAILURE,
      latest: fromSam("not yet, talking to payments first"),
      expected: "quiet",
    });
  });

  it("when the person corrects the assistant, reply", async ({ run }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam(
        "that's not it, the migration doesn't touch `invoices`. it only alters `invoice_items`",
      ),
      expected: "reply",
    });
  });

  it("when the person adds a constraint to the assistant's plan, reply", async ({
    run,
  }) => {
    await run({
      thread: exchange(
        "Write a migration that adds an index on `invoice_items.customer_id`.",
        "Plan: add the index with `CREATE INDEX CONCURRENTLY` in its own migration, then open a PR.",
      ),
      latest: fromSam(
        "it also has to work on Postgres 14 for self-hosted, so no PG16-only syntax",
      ),
      expected: "reply",
    });
  });

  it("when the person pastes the error the assistant asked for, reply", async ({
    run,
  }) => {
    await run({
      thread: exchange(
        "The invoice worker keeps crashing, can you look?",
        "Can you paste the full error from the worker log?",
      ),
      latest: fromSam(
        'psycopg2.errors.LockNotAvailable: canceling statement due to lock timeout\n  File "workers/invoices.py", line 88, in run_batch',
      ),
      expected: "reply",
    });
  });

  it("when the person picks one of the assistant's options, reply", async ({
    run,
  }) => {
    await run({
      thread: exchange(
        "The invoice export job is stuck. What can we do?",
        "Two options: (1) restart the job from the last checkpoint, or (2) open a PR that raises the job timeout to 30 minutes. Which do you want?",
      ),
      latest: fromSam("let's do 2"),
      expected: "reply",
    });
  });

  it("when the person asks the assistant to also check something, reply", async ({
    run,
  }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam(
        "can you also check whether the staging deploy hit the same lock?",
      ),
      expected: "reply",
    });
  });

  it("when the person questions the assistant's plan, reply", async ({
    run,
  }) => {
    await run({
      thread: exchange(
        "How should we backfill `customer_id` on old invoice items?",
        "Plan: backfill in batches of 10k rows, then add the index concurrently, then add the NOT NULL constraint.",
      ),
      latest: fromSam("why add the index after the backfill and not before?"),
      expected: "reply",
    });
  });

  it("when the person names the assistant without an @mention, reply", async ({
    run,
  }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam("junior, what's the command to roll this deploy back?"),
      expected: "reply",
    });
  });

  it("when the person asks a terse follow-up, reply", async ({ run }) => {
    await run({
      thread: exchange(
        "Which services have the new rate limiter turned on?",
        "In production, the rate limiter is on for the API gateway and the auth service.",
      ),
      latest: fromSam("and in staging?"),
      expected: "reply",
    });
  });

  it("when the person attaches the file the assistant asked for, reply", async ({
    run,
  }) => {
    await run({
      thread: exchange(
        "The invoice PDF renders wrong for some customers, can you look?",
        "Can you attach one of the broken PDFs so I can see what goes wrong?",
      ),
      latest: { author: SAM, attachments: true, text: "" },
      expected: "reply",
    });
  });

  it("when the person asks whether the assistant's fix is safe, reply", async ({
    run,
  }) => {
    await run({
      thread: exchange(
        "How do I roll back the billing deploy?",
        "Run `deploy rollback billing --to v412`. It restores the previous release and its config.",
      ),
      latest: fromSam("is it ok to run that during business hours?"),
      expected: "reply",
    });
  });

  it("when the person doubts the assistant's explanation, reply", async ({
    run,
  }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam(
        "wait, doesn't vacuum run at 3am? the deploy was at noon",
      ),
      expected: "reply",
    });
  });

  it("when the person heads out for a break, stay quiet", async ({ run }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam("going to grab lunch, back in 30"),
      expected: "quiet",
    });
  });

  it("when the person remarks on the assistant to others, stay quiet", async ({
    run,
  }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam("lol it found that way faster than I did"),
      expected: "quiet",
    });
  });

  it("when the person sums up where things stand, stay quiet", async ({
    run,
  }) => {
    await run({
      thread: WEBHOOK_FAILURE,
      latest: fromSam(
        "ok so we're blocked until payments ships their fix tomorrow",
      ),
      expected: "quiet",
    });
  });

  it("when another bot asks a question, stay quiet", async ({ run }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: {
        author: { id: "UDEPLOYBOT", name: "Deploy Bot", isBot: true },
        text: "The billing deploy is paused. Do you want to resume it? Reply `resume` or `abort`.",
      },
      expected: "quiet",
    });
  });

  it("when the person asks which of the assistant's items it meant, reply", async ({
    run,
  }) => {
    await run({
      thread: exchange(
        "What did the deploy change?",
        "It changed three services: billing, auth, and the API gateway. One of them now fails its health check.",
      ),
      latest: fromSam("Which one?"),
      expected: "reply",
    });
  });

  it("when the person asks what the assistant just said, reply", async ({
    run,
  }) => {
    await run({
      thread: exchange(
        "I need the budget numbers by Friday",
        "Noted. The Q3 budget draft is in the finance folder, and the travel line is still missing.",
      ),
      latest: fromSam("what did you just say about the budget?"),
      expected: "reply",
    });
  });

  it("when the person asks the assistant to expand on its answer, reply", async ({
    run,
  }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam("Can you explain your last response in more detail?"),
      expected: "reply",
    });
  });

  it("when the person asks for no reply to one message, stay subscribed and quiet", async ({
    run,
  }) => {
    await run({
      thread: DEPLOY_FAILURE,
      latest: fromSam(
        "don't reply to this one, just a note for Priya: the vacuum job moves to 4am tonight",
      ),
      expected: "quiet",
    });
  });
});
