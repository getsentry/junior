import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";
import { loadJuniorTestEnvFiles } from "../junior/tests/fixtures/env";

const workspaceRoot = path.resolve(import.meta.dirname, "../..");

loadJuniorTestEnvFiles({
  env: process.env,
  packageRoots: [import.meta.dirname],
  workspaceRoot,
});
// Each app gets its own empty state, as in Junior's tests. Shared state would
// keep cached Users that an emptied database no longer has.
process.env["JUNIOR_STATE_ADAPTER"] = "memory";

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@dashboard\//,
        replacement: `${path.resolve(import.meta.dirname, "src/client")}/`,
      },
      {
        find: /^@sentry\/junior$/,
        replacement: path.resolve(import.meta.dirname, "../junior/src/app.ts"),
      },
      {
        find: /^@sentry\/junior\/api$/,
        replacement: path.resolve(import.meta.dirname, "../junior/src/api.ts"),
      },
      {
        find: /^@sentry\/junior\/api\/schema$/,
        replacement: path.resolve(
          import.meta.dirname,
          "../junior/src/api/schema.ts",
        ),
      },
      {
        find: /^@sentry\/junior\/api\/people\/list$/,
        replacement: path.resolve(
          import.meta.dirname,
          "../junior/src/api/people/list.ts",
        ),
      },
      {
        find: /^@sentry\/junior\/api\/people\/profile$/,
        replacement: path.resolve(
          import.meta.dirname,
          "../junior/src/api/people/profile.ts",
        ),
      },
      {
        find: /^@sentry\/junior\/reporting$/,
        replacement: path.resolve(
          import.meta.dirname,
          "../junior/src/reporting.ts",
        ),
      },
      {
        find: /^@\//,
        replacement: `${path.resolve(import.meta.dirname, "../junior/src")}/`,
      },
    ],
  },
  test: {
    exclude: [...configDefaults.exclude, "e2e/**"],
    include: ["tests/**/*.{test,spec}.{ts,tsx}", "visual/**/*.test.ts"],
    server: {
      deps: {
        // `dashboard-output` imports the server that Nitro built, with all of
        // Junior in one file. Node loads it as it is. Through Vite, it blocks
        // the main process for about 7s, and the module loads of every other
        // test file wait.
        external: [/\/\.vercel\/output\/functions\//],
      },
    },
    // Junior's Postgres harness, so route tests read and write real state.
    // A test that sends SQL calls `useDatabase()`.
    globalSetup: [
      path.resolve(
        import.meta.dirname,
        "../junior/tests/fixtures/postgres/global-setup.ts",
      ),
    ],
    setupFiles: [
      path.resolve(
        import.meta.dirname,
        "../junior/tests/fixtures/postgres/setup.ts",
      ),
      path.resolve(import.meta.dirname, "../junior/tests/fixtures/logging.ts"),
    ],
    coverage: {
      provider: "v8",
      reporter: ["json", "lcov"],
      reportsDirectory: "./coverage",
      include: ["src/**/*.{ts,tsx}"],
    },
  },
});
