import { beforeEach, onTestFinished } from "vitest";
import {
  createAppContext,
  type AppContext,
  type AppContextInput,
  type AppPaths,
} from "@/app/context";
import { resolveAppPaths } from "@/chat/discovery";
import { createSandboxProvider } from "@/chat/sandbox/provider";
import { loadConfig, type ConfigInput } from "@/config";
import type { Env } from "@/config/fields";
import { SUITE_EXPERIMENTAL } from "./suite-experimental";

/** What a test gives to build its app context. */
export interface TestAppContextInput extends Partial<
  Omit<AppContextInput, "env" | "paths">
> {
  /** Paths over the paths of the working directory's app. */
  paths?: Partial<AppPaths>;
  /** Config options over `process.env`, when `config` is not given. */
  options?: ConfigInput;
  /** Vars to set or unset over `process.env`. */
  env?: Env;
}

/**
 * Give each test in this file or `describe` its own app context. Call it at
 * file or describe scope, and keep what it returns: the test's app, which
 * exists only while a test runs. Each test's context is built and released
 * like `createTestAppContext` does it. Give `input` as a function when it
 * reads env that an earlier `beforeEach` sets.
 */
export function useAppContext(
  input: TestAppContextInput | (() => TestAppContextInput) = {},
): () => AppContext {
  // The caller's app for the running test. Each call has its own.
  let app: AppContext | undefined;
  beforeEach(() => {
    app = createTestAppContext(typeof input === "function" ? input() : input);
    onTestFinished(() => {
      app = undefined;
    });
  });
  return () => {
    if (!app) {
      throw new Error("The test app exists only while a test runs");
    }
    return app;
  };
}

/**
 * Build an app context for the current test, like createApp builds it. Its
 * config is the suite's over `process.env`, with `options` and `env`, unless
 * `input` gives one. Call it in a test or `beforeEach`, after the env that
 * the test sets. The context closes when the test ends.
 */
export function createTestAppContext(
  input: TestAppContextInput = {},
): AppContext {
  return closeWithTest(
    buildTestAppContext(
      { createAppContext, createSandboxProvider, loadConfig, resolveAppPaths },
      input,
    ),
  );
}

/**
 * Build an app context for the current test from the module copies that
 * dynamic imports see now. Use it after a module reset and `vi.doMock`, so
 * the context and the modules under test share the mocks.
 */
export async function createFreshAppContext(
  input: TestAppContextInput = {},
): Promise<AppContext> {
  // Import one at a time: parallel imports can load a module that a test
  // mocks with an async `vi.doMock` factory before the mock.
  const contextModule = await import("@/app/context");
  const config = await import("@/config");
  const discovery = await import("@/chat/discovery");
  const sandboxProvider = await import("@/chat/sandbox/provider");
  return closeWithTest(
    buildTestAppContext(
      {
        createAppContext: contextModule.createAppContext,
        createSandboxProvider: sandboxProvider.createSandboxProvider,
        loadConfig: config.loadConfig,
        resolveAppPaths: discovery.resolveAppPaths,
      },
      input,
    ),
  );
}

type ContextModules = {
  createAppContext: typeof createAppContext;
  createSandboxProvider: typeof createSandboxProvider;
  loadConfig: typeof loadConfig;
  resolveAppPaths: typeof resolveAppPaths;
};

function buildTestAppContext(
  modules: ContextModules,
  { options, env: overrides, paths, ...input }: TestAppContextInput,
): AppContext {
  const env = { ...process.env, ...overrides };
  const config =
    input.config ??
    modules.loadConfig({
      env,
      options: { experimental: SUITE_EXPERIMENTAL, ...options },
    });
  return modules.createAppContext({
    ...input,
    // Without a test provider, config selects one, like createApp.
    sandboxProvider: input.sandboxProvider ?? modules.createSandboxProvider,
    paths: { ...modules.resolveAppPaths(), ...paths },
    config,
    env,
  });
}

function closeWithTest(context: AppContext): AppContext {
  onTestFinished(() => context.close());
  return context;
}
