import { defineConfig } from "vitest/config";
import path from "node:path";
import DurationSequencer from "./tests/fixtures/duration-sequencer";
import { loadJuniorTestEnvFiles } from "./tests/fixtures/env";

const workspaceRoot = path.resolve(__dirname, "../..");
const packageRoot = process.cwd();

loadJuniorTestEnvFiles({
  env: process.env,
  workspaceRoot,
  packageRoots: [packageRoot],
});

process.env["AI_GATEWAY_API_KEY"] = "test-gateway-key";
process.env["JUNIOR_SECRET"] = "junior-test-secret";
process.env["JUNIOR_STATE_ADAPTER"] = "memory";
process.env["JUNIOR_ATTACHMENT_STORAGE_PROVIDER"] = "memory";
process.env["JUNIOR_STATE_KEY_PREFIX"] ??= `junior:test:${process.pid}`;

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      "#junior/config": path.resolve(
        __dirname,
        "tests/fixtures/virtual-config.ts",
      ),
      "#junior/system-prompts": path.resolve(
        __dirname,
        "tests/fixtures/virtual-system-prompts.ts",
      ),
      "@sentry/junior-mcp-gateway": path.resolve(
        __dirname,
        "../junior-mcp-gateway/src/index.ts",
      ),
      "@sentry/junior-plugin-api": path.resolve(
        __dirname,
        "../junior-plugin-api/src/index.ts",
      ),
      "@sentry/junior-notion": path.resolve(
        __dirname,
        "../junior-notion/src/index.ts",
      ),
      "@sentry/junior-sentry": path.resolve(
        __dirname,
        "../junior-sentry/src/index.ts",
      ),
    },
  },
  test: {
    environment: "node",
    unstubEnvs: true,
    provide: { liveAiGateway: false },
    execArgv: ["--import", import.meta.resolve("@sentry/node/import")],
    sequence: { sequencer: DurationSequencer },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/unit/**/*.test.ts"],
          isolate: false,
        },
      },
      {
        extends: true,
        test: {
          name: "component",
          include: ["tests/component/**/*.test.ts"],
          isolate: false,
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          isolate: false,
          setupFiles: ["tests/fixtures/integration-database-setup.ts"],
        },
      },
    ],
    globalSetup: ["tests/fixtures/postgres/global-setup.ts"],
    setupFiles: [
      "tests/msw/setup.ts",
      "tests/fixtures/postgres/setup.ts",
      "tests/fixtures/setup.ts",
      "tests/fixtures/logging.ts",
    ],
  },
});
