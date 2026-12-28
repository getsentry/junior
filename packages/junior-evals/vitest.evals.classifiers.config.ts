import { randomUUID } from "node:crypto";
import path from "node:path";
import DefaultEvalReporter from "vitest-evals/reporter";
import { defineConfig } from "vitest/config";
import { loadJuniorTestEnvFiles } from "../junior/tests/fixtures/env";

const juniorPackageRoot = path.resolve(__dirname, "../junior");
const workspaceRoot = path.resolve(__dirname, "../..");
const evalsPackageRoot = __dirname;
const pluginApiPackageRoot = path.resolve(__dirname, "../junior-plugin-api");
const CLASSIFIER_EVAL_TEST_TIMEOUT_MS = 90_000;
const evalReportPath = path.resolve(
  evalsPackageRoot,
  process.env["VITEST_EVALS_OUTPUT_FILE"] ?? "classifiers-results.json",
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
  `junior:eval-classifiers:${randomUUID()}`;
process.env["REDIS_URL"] =
  process.env["JUNIOR_EVAL_REDIS_URL"]?.trim() || "redis://127.0.0.1:6382";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(juniorPackageRoot, "src"),
      "@sentry/junior-mcp-gateway": path.resolve(
        __dirname,
        "../junior-mcp-gateway/src/index.ts",
      ),
      "@sentry/junior-plugin-api": path.resolve(
        pluginApiPackageRoot,
        "src/index.ts",
      ),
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
    include: ["evals/classifiers/**/*.eval.ts"],
    maxWorkers: 1,
    sequence: { setupFiles: "list" },
    setupFiles: [
      path.resolve(__dirname, "src/stable-setup.ts"),
      path.resolve(juniorPackageRoot, "tests/fixtures/logging.ts"),
      path.resolve(__dirname, "src/model-spans.ts"),
      path.resolve(
        juniorPackageRoot,
        "tests/fixtures/integration-database-setup.ts",
      ),
      path.resolve(juniorPackageRoot, "tests/fixtures/postgres/setup.ts"),
      "@sentry/roach/vitest/setup",
      path.resolve(__dirname, "src/fetch-setup.ts"),
    ],
    outputFile: { json: evalReportPath },
    reporters: [new DefaultEvalReporter(), "json"],
    testTimeout: CLASSIFIER_EVAL_TEST_TIMEOUT_MS,
  },
});
