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

function pluginSource(name: string): string {
  return path.resolve(packagesRoot, name, "src/index.ts");
}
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
      "@sentry/junior-mcp-gateway": pluginSource("junior-mcp-gateway"),
      "@sentry/junior-notion": pluginSource("junior-notion"),
      "@sentry/junior-plugin-api": path.resolve(
        pluginApiPackageRoot,
        "src/index.ts",
      ),
      "@sentry/junior-vercel": pluginSource("junior-vercel"),
      "@sentry/junior-vimeo": pluginSource("junior-vimeo"),
    },
    tsconfigPaths: true,
  },
  test: {
    environment: "node",
    execArgv: ["--import", import.meta.resolve("@sentry/node/import")],
    fileParallelism: false,
    globalSetup: [
      "@sentry/roach/vitest",
      path.resolve(__dirname, "postgres-global-setup.ts"),
    ],
    include: ["evals/guardian/**/*.eval.ts"],
    maxWorkers: 1,
    provide: { liveAiGateway: true },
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
