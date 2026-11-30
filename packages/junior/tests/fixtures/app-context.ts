import { beforeEach, onTestFinished } from "vitest";
import {
  createAppContext,
  installAppContext,
  type AppContext,
  type AppContextInput,
} from "@/app/context";
import { resolveAppPaths } from "@/chat/discovery";
import { loadConfig, type ConfigInput } from "@/config";
import type { Env } from "@/config/fields";
import { SUITE_EXPERIMENTAL } from "./suite-experimental";

/** What a test gives to build its app context. */
export interface TestAppContextInput extends Partial<
  Omit<AppContextInput, "env">
> {
  /** Config options over `process.env`, when `config` is not given. */
  options?: ConfigInput;
  /** Vars to set or unset over `process.env`. */
  env?: Env;
}

/**
 * Give each test in this file or `describe` its own app context. Call it at
 * file or describe scope, and keep what it returns: the test's app, which
 * exists only while a test runs. Each test's context is built and released
 * like `installTestAppContext` does it. Give `input` as a function when it
 * reads env that an earlier `beforeEach` sets.
 */
export function useAppContext(
  input: TestAppContextInput | (() => TestAppContextInput) = {},
): () => AppContext {
  // The caller's app for the running test. Each call has its own.
  let app: AppContext | undefined;
  beforeEach(() => {
    app = installTestAppContext(typeof input === "function" ? input() : input);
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
 * Install an app context for the current test, built like createApp builds
 * it. Its config is the installed context's, or with `options` or `env` the
 * suite's over `process.env`, unless `input` gives one. Call it in a test or
 * `beforeEach`, after the env that the test sets. When the test ends, the
 * context closes, and then the previous one comes back.
 */
export function installTestAppContext(
  input: TestAppContextInput = {},
): AppContext {
  const previous = installAppContext(undefined);
  installAppContext(previous);
  const context = buildTestAppContext(
    { createAppContext, loadConfig, resolveAppPaths },
    previous,
    input,
  );
  installForTest(installAppContext, context);
  return context;
}

/**
 * Install an app context for the current test into the module copy that
 * dynamic imports see now. Use it after a module reset and `vi.doMock`, so
 * the context and the modules under test share the mocks.
 */
export async function installFreshAppContext(
  input: TestAppContextInput = {},
): Promise<AppContext> {
  // Import one at a time: parallel imports can load a module that a test
  // mocks with an async `vi.doMock` factory before the mock.
  const contextModule = await import("@/app/context");
  const config = await import("@/config");
  const discovery = await import("@/chat/discovery");
  const install = contextModule.installAppContext;
  const previous = install(undefined);
  install(previous);
  const context = buildTestAppContext(
    {
      createAppContext: contextModule.createAppContext,
      loadConfig: config.loadConfig,
      resolveAppPaths: discovery.resolveAppPaths,
    },
    previous,
    input,
  );
  installForTest(install, context);
  return context;
}

type ContextModules = {
  createAppContext: typeof createAppContext;
  loadConfig: typeof loadConfig;
  resolveAppPaths: typeof resolveAppPaths;
};

function buildTestAppContext(
  modules: ContextModules,
  previous: AppContext | undefined,
  { options, env: overrides, ...input }: TestAppContextInput,
): AppContext {
  const inherited = !options && !overrides ? previous : undefined;
  const env = inherited?.env ?? { ...process.env, ...overrides };
  const config =
    input.config ??
    inherited?.config ??
    modules.loadConfig({
      env,
      options: { experimental: SUITE_EXPERIMENTAL, ...options },
    });
  return modules.createAppContext({
    paths: modules.resolveAppPaths(),
    ...input,
    config,
    env,
  });
}

function installForTest(
  install: typeof installAppContext,
  context: AppContext,
): void {
  const previous = install(context);
  onTestFinished(() => release(install, context, previous));
}

// A context closes while it is installed, because its background work, such
// as title generation, reads it. Contexts that a test built with createApp
// sit above this one and close first, each putting back the one below it.
async function release(
  install: typeof installAppContext,
  context: AppContext,
  previous: AppContext | undefined,
): Promise<void> {
  try {
    await closeContextsAbove(install, context, previous);
  } finally {
    try {
      install(context);
      await context.close();
    } finally {
      install(previous);
    }
  }
}

async function closeContextsAbove(
  install: typeof installAppContext,
  context: AppContext,
  previous: AppContext | undefined,
): Promise<void> {
  let current = installedContext(install);
  while (current && current !== context && current !== previous) {
    await current.close();
    const next = installedContext(install);
    // A context that does not put back the one below it ends the walk.
    if (next === current) return;
    current = next;
  }
}

function installedContext(
  install: typeof installAppContext,
): AppContext | undefined {
  const current = install(undefined);
  install(current);
  return current;
}
