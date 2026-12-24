import { defineConfig } from "vitest/config";
import path from "node:path";
import { loadJuniorTestEnvFiles } from "../junior/tests/fixtures/env";

const juniorPackageRoot = path.resolve(__dirname, "../junior");
const workspaceRoot = path.resolve(__dirname, "../..");
const pluginApiPackageRoot = path.resolve(__dirname, "../junior-plugin-api");
const packagesRoot = path.resolve(__dirname, "..");

function pluginSource(name: string): string {
  return path.resolve(packagesRoot, name, "src/index.ts");
}

loadJuniorTestEnvFiles({
  env: process.env,
  workspaceRoot,
  packageRoots: [juniorPackageRoot, __dirname],
});

process.env["JUNIOR_STATE_ADAPTER"] = "memory";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(juniorPackageRoot, "src"),
      "@sentry/junior-github": pluginSource("junior-github"),
      "@sentry/junior-google": pluginSource("junior-google"),
      "@sentry/junior-mcp-gateway": pluginSource("junior-mcp-gateway"),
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
    provide: { liveAiGateway: false },
    globalSetup: [path.resolve(__dirname, "postgres-global-setup.ts")],
    include: ["tests/**/*.test.ts"],
    setupFiles: [
      path.resolve(juniorPackageRoot, "tests/fixtures/logging.ts"),
      path.resolve(juniorPackageRoot, "tests/msw/setup.ts"),
      path.resolve(juniorPackageRoot, "tests/fixtures/postgres/setup.ts"),
      path.resolve(
        juniorPackageRoot,
        "tests/fixtures/integration-database-setup.ts",
      ),
    ],
  },
});
