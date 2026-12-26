import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";
import { loadJuniorTestEnvFiles } from "../junior/tests/fixtures/env";

const workspaceRoot = path.resolve(import.meta.dirname, "../..");

loadJuniorTestEnvFiles({
  env: process.env,
  packageRoots: [import.meta.dirname],
  workspaceRoot,
});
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
    isolate: false,
    exclude: [...configDefaults.exclude, "e2e/**"],
    include: ["tests/**/*.{test,spec}.{ts,tsx}", "visual/**/*.test.ts"],
    server: {
      deps: {
        external: [/\/\.vercel\/output\/functions\//],
      },
    },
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
  },
});
