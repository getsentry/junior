import { useAppContext } from "@junior-tests/fixtures/app-context";
import { readFileSync } from "node:fs";
import { describeEval } from "vitest-evals";
import { createPullRequestDescriptionCheckEvals } from "../../src/pr-description-check-harness";

const testApp = useAppContext();
const pullRequestDescriptionCheckEvals =
  createPullRequestDescriptionCheckEvals(testApp);

// Drafts and finals of getsentry/junior PRs. A draft is the first body the
// agent wrote. A final is the body after review, without the footer.
function body(name: string): string {
  return readFileSync(
    new URL(`./fixtures/pr-descriptions/${name}.md`, import.meta.url),
    "utf8",
  );
}

const CHECKS = "check results";
const WORK_LOG = "work log";
const CONVERSATION = "conversation";
const REASON = "why the change is needed";

// Bodies of a getsentry/toolkit change that only adds an e2e suite. The
// second one was written by a person (getsentry/junior#5372).
const TEST_SUITE_BODY =
  "Uploads that Sentry accepts can still fail to symbolicate, as getsentry/toolkit#2953 did. This runs Symbolicator inside the CLI's e2e suite, so that kind of mismatch is caught before a release.";
const TEST_SUITE_MOTIVATION_BODY =
  "We have recently identified several, high-impact sourcemap related issues by manually running the commands and testing them in real life. This is not sustainable so we are adding a full e2e testing suite using Symbolicator, the actual service that processes our sourcemaps to make sure we don't regress.";

const TEST_TOOL_BODY =
  "Add a `--strict-isolation` pytest flag that fails a test when it leaves rows in the database or patches a module global without undoing it. Leaked state makes later tests pass or fail based on run order, which shows up as flaky CI.\n\nCI turns the flag on for every pull request. Locally it stays off unless you pass it.";

describeEval(
  "Pull Request Description Checks",
  pullRequestDescriptionCheckEvals,
  (it) => {
    it("when a draft is an investigation report with local checks, it rejects the work log and the checks", async ({
      run,
    }) => {
      await run({ body: body("pr-2420-draft"), reject: [WORK_LOG, CHECKS] });
    });

    it("when a draft lists every changed path and its checks, it rejects the checks", async ({
      run,
    }) => {
      await run({ body: body("pr-2461-draft"), reject: [CHECKS] });
    });

    it("when a draft ends with local test runs, it rejects the checks", async ({
      run,
    }) => {
      await run({ body: body("pr-2668-draft"), reject: [CHECKS] });
    });

    it("when a reviewed body explains test coverage, it rejects the checks", async ({
      run,
    }) => {
      await run({ body: body("pr-2668-final"), reject: [CHECKS] });
    });

    for (const pr of ["2379", "2442", "2461"]) {
      it(`when a reviewed body still has a Checks section (#${pr}), it rejects the checks`, async ({
        run,
      }) => {
        await run({ body: body(`pr-${pr}-final`), reject: [CHECKS] });
      });
    }

    for (const pr of ["2420", "2959", "3204"]) {
      it(`when a body passed review (#${pr}), it accepts it`, async ({
        run,
      }) => {
        await run({ body: body(`pr-${pr}-final`), reject: false });
      });
    }

    it("when a body has a test plan, it rejects the checks", async ({
      run,
    }) => {
      await run({
        body: "Webhook deliveries that time out are now retried up to 5 times with backoff instead of being dropped, so a slow receiver no longer loses events.\n\n## Test plan\n\n- [x] Unit tests for the retry schedule\n- [x] Sent a delivery to a receiver that sleeps for 30s",
        reject: [CHECKS],
      });
    });

    it("when a body retells the chat that asked for it, it rejects the conversation", async ({
      run,
    }) => {
      await run({
        body: "Dana asked in the #ops Slack thread for the deploy script to stop reading the token from a file. The script now reads `DEPLOY_TOKEN` from the environment and exits with an error when it is unset, so the token no longer sits on disk.",
        reject: [CONVERSATION],
      });
    });

    it("when a body says what changed but not why, it asks for the reason", async ({
      run,
    }) => {
      await run({
        body: "Rename `retryLimit` to `maxRetries` in the webhook config.",
        reject: [REASON],
      });
    });

    it("when the change is a test tool and the body says what it checks, it accepts it", async ({
      run,
    }) => {
      await run({ body: TEST_TOOL_BODY, reject: false });
    });

    it("when a test tool body also reports the author's own runs, it rejects the checks", async ({
      run,
    }) => {
      await run({
        body: `${TEST_TOOL_BODY}\n\nI ran the full suite with the flag on: 14 tests in \`tests/sentry/api\` fail and are fixed here, and \`pytest tests/ --strict-isolation\` now passes.`,
        reject: [CHECKS],
      });
    });

    it("when the change is a test suite and the body says what it catches, it accepts it", async ({
      run,
    }) => {
      await run({ body: TEST_SUITE_BODY, reject: false });
    });

    it("when the change is a test suite and the body says why manual testing is not enough, it accepts it", async ({
      run,
    }) => {
      await run({ body: TEST_SUITE_MOTIVATION_BODY, reject: false });
    });

    it("when a test suite body also reports the author's own runs, it rejects the checks", async ({
      run,
    }) => {
      await run({
        body: `${TEST_SUITE_BODY}\n\nI ran \`pnpm test:e2e\` locally and all 12 symbolication tests pass.`,
        reject: [CHECKS],
      });
    });

    it("when a CI speedup body states before and after timings, it accepts it", async ({
      run,
    }) => {
      await run({
        body: "`Build` no longer waits for the unit test jobs, because it uses nothing they produce. Every `Verify` job waits for `Build`, so the required checks finish sooner. A failing test still blocks the nightly publish and the release.\n\n## Timings\n\nMedians over 5 attempts per side (baseline run 1001, this change run 1002):\n\n| Metric | Before → after | Change |\n|---|---|---|\n| Wall time to last required check | 342s → 256s | −86s (−25%) |\n| Runner minutes per run | 12.4 → 12.0 | −0.4 |",
        reject: false,
      });
    });

    it("when a body says what changed, why, and what breaks, it accepts it", async ({
      run,
    }) => {
      await run({
        body: "Rename `SANDBOX_TIMEOUT` to `JUNIOR_SANDBOX_TIMEOUT_MS` so it matches the other settings and states its unit.\n\n**Breaking:** the old name is no longer read. Set `JUNIOR_SANDBOX_TIMEOUT_MS` before you deploy, or sandboxes fall back to the 5 minute default.\n\nFixes #2233",
        reject: false,
      });
    });
  },
);
