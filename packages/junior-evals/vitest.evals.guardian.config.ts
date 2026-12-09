import { defineConfig } from "vitest/config";
import { randomUUID } from "node:crypto";
import DefaultEvalReporter from "vitest-evals/reporter";
import path from "node:path";
import { loadJuniorTestEnvFiles } from "../junior/tests/fixtures/env";

const juniorPackageRoot = path.resolve(__dirname, "../junior");
const workspaceRoot = path.resolve(__dirname, "../..");
const evalsPackageRoot = __dirname;
const pluginApiPackageRoot = path.resolve(__dirname, "../junior-plugin-api");
const packagesRoot = path.resolve(__dirname, "..");

// Read plugins from source, so cases see the agent's current tools.
function pluginSource(name: string): string {
  return path.resolve(packagesRoot, name, "src/index.ts");
}
// Leave room for provider retry inside the separate 60-second review budget.
// The input audit (`GUARDIAN_ABLATIONS`) runs many samples for each case.
const GUARDIAN_EVAL_TEST_TIMEOUT_MS = process.env["GUARDIAN_ABLATIONS"]
  ? 900_000
  : 90_000;
const evalReportPath = path.resolve(
  evalsPackageRoot,
  process.env["VITEST_EVALS_OUTPUT_FILE"] ?? "guardian-results.json",
);

loadJuniorTestEnvFiles({
  env: process.env,
  workspaceRoot,
  packageRoots: [juniorPackageRoot, evalsPackageRoot],
});

process.env["JUNIOR_SECRET"] = "junior-test-secret";
process.env["JUNIOR_BASE_URL"] ??= "https://junior.example.com";
// Guardian cases do not touch Redis state, but keep a loopback default so any
// accidental shared import that reads REDIS_URL stays sandboxed.
process.env["JUNIOR_STATE_ADAPTER"] = "redis";
process.env["JUNIOR_STATE_KEY_PREFIX"] ??=
  `junior:eval-guardian:${randomUUID()}`;
process.env["REDIS_URL"] =
  process.env["JUNIOR_EVAL_REDIS_URL"]?.trim() || "redis://127.0.0.1:6382";
process.env["AI_GUARDIAN_MODEL"] ??= "openai/gpt-6-luna";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(juniorPackageRoot, "src"),
      "@sentry/junior-github": pluginSource("junior-github"),
      "@sentry/junior-google": pluginSource("junior-google"),
      "@sentry/junior-linear": pluginSource("junior-linear"),
      "@sentry/junior-notion": pluginSource("junior-notion"),
      "@sentry/junior-plugin-api": path.resolve(
        pluginApiPackageRoot,
        "src/index.ts",
      ),
      "@sentry/junior-vercel": pluginSource("junior-vercel"),
      "@sentry/junior-vimeo": pluginSource("junior-vimeo"),
    },
    // Vite 8 resolves tsconfig `paths` natively here:
    // https://vite.dev/config/shared-options.html#resolve-tsconfigpaths
    tsconfigPaths: true,
  },
  test: {
    environment: "node",
    // Sentry's runtime hook injects the pi-ai tracing channels, which the
    // spans that `model-spans.ts` reads come from.
    execArgv: ["--import", import.meta.resolve("@sentry/nitro/import")],
    fileParallelism: false,
    // AI Gateway access goes through Roach (`roach.json`). Postgres holds the
    // state that cases name.
    globalSetup: [
      "@sentry/roach/vitest",
      path.resolve(__dirname, "postgres-global-setup.ts"),
    ],
    include: ["evals/guardian/**/*.eval.ts"],
    maxWorkers: 1,
    provide: { liveAiGateway: true },
    // `fetch-setup.ts` must run after the Roach setup file, and the state
    // setup after the tables are emptied.
    sequence: { setupFiles: "list" },
    setupFiles: [
      path.resolve(__dirname, "src/stable-setup.ts"),
      path.resolve(juniorPackageRoot, "tests/fixtures/logging.ts"),
      path.resolve(__dirname, "src/model-spans.ts"),
      path.resolve(
        juniorPackageRoot,
        "tests/fixtures/integration-database-setup.ts",
      ),
      path.resolve(juniorPackageRoot, "tests/msw/setup.ts"),
      path.resolve(juniorPackageRoot, "tests/fixtures/postgres/setup.ts"),
      path.resolve(__dirname, "src/guardian-state-setup.ts"),
      "@sentry/roach/vitest/setup",
      path.resolve(__dirname, "src/fetch-setup.ts"),
    ],
    outputFile: { json: evalReportPath },
    reporters: [new DefaultEvalReporter(), "json"],
    testTimeout: GUARDIAN_EVAL_TEST_TIMEOUT_MS,
  },
});
