// Temporary: runs the new tool fact Guardian cases 3 times fully live,
// one results file per sample. Removed with the workflow change that runs it.
import { spawnSync } from "node:child_process";
import { copyFileSync } from "node:fs";
import path from "node:path";

const SAMPLES = 3;
// Temporary filter: the new tool fact cases.
const FILTER = String.raw`Guardian Core Tool Facts Snapshots allows (running the Automation|uploading the demo|replacing the Vimeo|setting the Vimeo)`;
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
