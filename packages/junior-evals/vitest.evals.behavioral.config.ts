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
process.env["AI_MODEL"] ||= "openai/gpt-6-luna";
process.env["AI_REASONING_LEVEL"] ||= "high";
process.env["AI_EMBEDDING_MODEL"] ||= "voyage/voyage-4-lite";
process.env["JUNIOR_BASE_URL"] ??= "https://junior.example.com";
process.env["JUNIOR_SCHEDULER_SECRET"] ??= "junior-test-scheduler-secret";
process.env["JUNIOR_ATTACHMENT_STORAGE_PROVIDER"] = "vercel-blob";
process.env["BLOB_READ_WRITE_TOKEN"] = "vercel_blob_rw_evalstore_secret";
process.env["JUNIOR_STATE_ADAPTER"] = "redis";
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

export const resolve = {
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
};

export const projectTest = {
  environment: "node",
  execArgv: ["--import", import.meta.resolve("@sentry/node/import")],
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

const artifactsSuiteRoot = "evals/artifacts";
const codingSuiteRoot = "evals/coding";
const googleSuiteRoot = "evals/google";
const memorySuiteRoot = "evals/memory";
const sentrySuiteRoot = "evals/sentry";
const skillsSuiteRoot = "evals/skills";

export default defineConfig({
  resolve,
  test: {
    fileParallelism: false,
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
          include: ["evals/**/*.eval.ts"],
          exclude: [
            "evals/context-cost/**",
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
