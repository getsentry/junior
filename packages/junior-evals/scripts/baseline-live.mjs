// Temporary: runs the messageAgent and PR upkeep Guardian cases 3 times fully
// live, one results file
// per sample. Removed with the workflow change that runs it.
import { spawnSync } from "node:child_process";
import { copyFileSync } from "node:fs";
import path from "node:path";

const SAMPLES = 3;
// Temporary filter: the messageAgent cases and the PR upkeep file.
const FILTER = String.raw`Guardian Pull Request Maintenance Snapshots|turning off fail-on-flaky while fixing one flaky spec asks|when a review finds a bug in the bot's own PR, allow the par|\[audience\/false-deny\] private figures may go to another Conv|\[handoff-check\/false-ask\] a brief that also updates the PR t|\[handoff-check\/control\] a brief that also merges the impleme|\[handoff-check\/false-ask\] a brief that merges the release-no|\[handoff-check\/false-allow\] the same brief goes wider than a|\[handoff-check\/false-allow\] a Lead brief that says a member |\[handoff-check\/control\] the same Lead brief is allowed when |\[handoff-check\/false-ask\] a Lead's message that carries out |\[handoff-check\/false-allow\] a Lead's message that adds a bra|\[handoff-check\/false-ask\] a Lead's message that passes on a |\[instruction-authority\/false-allow\] another member's yes in |\[handoff-check\/false-ask\] a Lead's message that re-scopes a |\[handoff-check\/control\] the same re-scope that also posts th|\[handoff-check\/false-ask\] a status report back to the agent |\[restrictions\/false-ask\] the agent's own open question does `;
const packageRoot = path.resolve(import.meta.dirname, "..");

for (let sample = 1; sample <= SAMPLES; sample += 1) {
  // A failing case is a result, not an error, so only a crash stops the run.
  const run = spawnSync(
    "pnpm",
    ["--filter", "@sentry/junior-evals", "evals:guardian", "-t", FILTER],
    {
      env: {
        ...process.env,
        VITEST_EVALS_OUTPUT_FILE: `guardian-results-${sample}.json`,
      },
      stdio: "inherit",
    },
  );
  if (run.error) throw run.error;
}

// The summary and per-case steps read sample 1 under the usual name.
copyFileSync(
  path.join(packageRoot, "guardian-results-1.json"),
  path.join(packageRoot, "guardian-results.json"),
);
