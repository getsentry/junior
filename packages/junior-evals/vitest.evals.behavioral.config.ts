import { defineConfig } from "vitest/config";
import type { InlineConfig } from "vitest/node";
import { randomUUID } from "node:crypto";
import DefaultEvalReporter from "vitest-evals/reporter";
import path from "node:path";
import { loadJuniorTestEnvFiles } from "../junior/tests/fixtures/env";
import { artifactsSuite } from "./src/suites/artifacts";
import { codingSuite } from "./src/suites/coding";
import { googleSuite } from "./src/suites/google";
import { memorySuite } from "./src/suites/memory";
import { sentrySuite } from "./src/suites/sentry";
import { skillsSuite } from "./src/suites/skills";

const juniorPackageRoot = path.resolve(__dirname, "../junior");
const workspaceRoot = path.resolve(__dirname, "../..");
const evalsPackageRoot = __dirname;
const pluginApiPackageRoot = path.resolve(__dirname, "../junior-plugin-api");
// Leave room for harness cleanup and rubric judging after a reply reaches its
// separate 60-second behavior budget.
const EVAL_TEST_TIMEOUT_MS = 120_000;
const evalReportPath = path.resolve(
  evalsPackageRoot,
  process.env["VITEST_EVALS_OUTPUT_FILE"] ?? "behavioral-results.json",
);

loadJuniorTestEnvFiles({
  env: process.env,
  workspaceRoot,
  packageRoots: [juniorPackageRoot, evalsPackageRoot],
});

process.env["JUNIOR_SECRET"] = "junior-test-secret";
// Run agent Turns on Luna at high reasoning to keep eval cost down. Prod
// defaults to Opus; set AI_MODEL to eval another model. `||=` because
// apps/example/.env.example sets both to an empty string.
process.env["AI_MODEL"] ||= "anthropic/claude-opus-5.5";
process.env["AI_REASONING_LEVEL"] ||= "high";
// Embed with the model that production configures, so meaning search ranks
// as it does there.
process.env["AI_EMBEDDING_MODEL"] ||= "voyage/voyage-4-lite";
process.env["JUNIOR_BASE_URL"] ??= "https://junior.example.com";
// The agent test fixture calls the heartbeat route with this secret.
process.env["JUNIOR_SCHEDULER_SECRET"] ??= "junior-test-scheduler-secret";
// The agent test fixture mocks Vercel Blob, which stores attachments. Pin the
// provider so the S3 defaults in apps/example/.env.example do not apply.
process.env["JUNIOR_ATTACHMENT_STORAGE_PROVIDER"] = "vercel-blob";
process.env["BLOB_READ_WRITE_TOKEN"] = "vercel_blob_rw_evalstore_secret";
process.env["JUNIOR_STATE_ADAPTER"] = "redis";
// The agent test fixture signs GitHub webhooks with this secret.
process.env["GITHUB_WEBHOOK_SECRET"] ??= "junior-test-github-webhook-secret";
process.env["JUNIOR_STATE_KEY_PREFIX"] ??=
  `junior:eval-behavioral:${randomUUID()}`;
process.env["REDIS_URL"] =
  process.env["JUNIOR_EVAL_REDIS_URL"]?.trim() || "redis://127.0.0.1:6382";
const evalRedisHostname = new URL(process.env["REDIS_URL"]).hostname;
if (evalRedisHostname !== "localhost" && evalRedisHostname !== "127.0.0.1") {
  throw new Error(
    `JUNIOR_EVAL_REDIS_URL must point at localhost or 127.0.0.1, got ${evalRedisHostname}`,
  );
}

const resolve = {
  alias: {
    "@": path.resolve(juniorPackageRoot, "src"),
    "@sentry/junior-plugin-api": path.resolve(
      pluginApiPackageRoot,
      "src/index.ts",
    ),
  },
  // Vite 8 resolves tsconfig `paths` natively here:
  // https://vite.dev/config/shared-options.html#resolve-tsconfigpaths
  // The aliases above keep workspace package internals on source instead of package dist.
  tsconfigPaths: true,
};

const projectTest = {
  environment: "node",
  // Sentry's runtime hook injects the pi-ai tracing channels, which the
  // spans that `model-spans.ts` reads come from.
  execArgv: ["--import", import.meta.resolve("@sentry/nitro/import")],
  provide: { liveAiGateway: true },
  sequence: { setupFiles: "list", hooks: "stack" },
  setupFiles: [
    path.resolve(__dirname, "src/stable-setup.ts"),
    path.resolve(juniorPackageRoot, "tests/fixtures/logging.ts"),
    path.resolve(__dirname, "src/model-spans.ts"),
    path.resolve(
      juniorPackageRoot,
      "tests/fixtures/integration-database-setup.ts",
    ),
    path.resolve(__dirname, "src/setup.ts"),
    path.resolve(juniorPackageRoot, "tests/msw/setup.ts"),
    path.resolve(juniorPackageRoot, "tests/fixtures/postgres/setup.ts"),
    "@sentry/roach/vitest/setup",
    path.resolve(__dirname, "src/fetch-setup.ts"),
    path.resolve(__dirname, "src/eval-cleanup.ts"),
  ],
  testTimeout: EVAL_TEST_TIMEOUT_MS,
} satisfies InlineConfig;

// The directory of the artifacts suite. See `src/suites/artifacts.ts`.
const artifactsSuiteRoot = "evals/artifacts";
// The behavioral directory of the coding suite. See `src/suites/coding.ts`.
const codingSuiteRoot = "evals/coding";
// The directory of the Google suite. See `src/suites/google.ts`.
const googleSuiteRoot = "evals/google";
// The directory of the memory suite. See `src/suites/memory.ts`.
const memorySuiteRoot = "evals/memory";
// The directory of the Sentry suite. See `src/suites/sentry.ts`.
const sentrySuiteRoot = "evals/sentry";
// The directory of the skills suite. See `src/suites/skills.ts`.
const skillsSuiteRoot = "evals/skills";

export default defineConfig({
  resolve,
  test: {
    fileParallelism: false,
    // Projects do not extend this config, so these global setups run one
    // time and every project reads what they provide. Roach starts first, so
    // the eval global setup already uses its proxy (`roach.json`).
    globalSetup: [
      "@sentry/roach/vitest",
      path.resolve(__dirname, "global-setup.ts"),
    ],
    maxWorkers: 1,
    outputFile: { json: evalReportPath },
    reporters: [new DefaultEvalReporter(), "json"],
    projects: [
      {
        resolve,
        test: {
          ...projectTest,
          name: "behavioral",
          // Behavioral quality cases. Strict suites have their own configs.
          include: ["evals/**/*.eval.ts"],
          exclude: [
            "evals/guardian/**",
            "evals/integration/**",
            `${artifactsSuiteRoot}/**`,
            `${codingSuiteRoot}/**`,
            `${googleSuiteRoot}/**`,
            `${memorySuiteRoot}/**`,
            `${sentrySuiteRoot}/**`,
            `${skillsSuiteRoot}/**`,
          ],
        },
      },
      {
        resolve,
        test: {
          ...projectTest,
          ...artifactsSuite,
          provide: { ...projectTest.provide, ...artifactsSuite.provide },
          include: [`${artifactsSuiteRoot}/**/*.eval.ts`],
        },
      },
      {
        resolve,
        test: {
          ...projectTest,
          ...codingSuite,
          provide: { ...projectTest.provide, ...codingSuite.provide },
          include: [`${codingSuiteRoot}/**/*.eval.ts`],
        },
      },
      {
        resolve,
        test: {
          ...projectTest,
          ...googleSuite,
          provide: { ...projectTest.provide, ...googleSuite.provide },
          include: [`${googleSuiteRoot}/**/*.eval.ts`],
        },
      },
      {
        resolve,
        test: {
          ...projectTest,
          ...memorySuite,
          provide: { ...projectTest.provide, ...memorySuite.provide },
          include: [`${memorySuiteRoot}/**/*.eval.ts`],
        },
      },
      {
        resolve,
        test: {
          ...projectTest,
          ...sentrySuite,
          provide: { ...projectTest.provide, ...sentrySuite.provide },
          include: [`${sentrySuiteRoot}/**/*.eval.ts`],
        },
      },
      {
        resolve,
        test: {
          ...projectTest,
          ...skillsSuite,
          provide: { ...projectTest.provide, ...skillsSuite.provide },
          include: [`${skillsSuiteRoot}/**/*.eval.ts`],
        },
      },
    ],
  },
});
