import { beforeEach, onTestFinished } from "vitest";
import {
  createAppContext,
  installAppContext,
  type AppContext,
  type AppContextInput,
} from "@/app/context";
import { resolveAppPaths } from "@/chat/discovery";
import { loadConfig } from "@/config";
import { SUITE_EXPERIMENTAL } from "./experimental-setup";

/**
 * Give each test in this file or `describe` its own app context. Call it at
 * file or describe scope. Each test's context is built and released like
 * `installTestAppContext` does it.
 */
export function useAppContext(input: Partial<AppContextInput> = {}): void {
  beforeEach(() => {
    installTestAppContext(input);
  });
}

/**
 * Install an app context for the current test, built like createApp builds
 * it. Its config is the suite's over `process.env` unless `input` gives one.
 * Call it in a test or `beforeEach`, after the env that the test sets. When
 * the test ends, the context closes, and then the previous one comes back.
 */
export function installTestAppContext(
  input: Partial<AppContextInput> = {},
): AppContext {
  const context = createAppContext({
    ...input,
    config: input.config ?? suiteConfig(loadConfig),
    env: input.env ?? process.env,
    paths: input.paths ?? resolveAppPaths(),
  });
  installForTest(installAppContext, context);
  return context;
}

/**
 * Install an app context for the current test into the module copy that
 * dynamic imports see now. Use it after a module reset and `vi.doMock`, so
 * the context and the modules under test share the mocks.
 */
export async function installFreshAppContext(
  input: Partial<AppContextInput> = {},
): Promise<AppContext> {
  // Import one at a time: parallel imports can load a module that a test
  // mocks with an async `vi.doMock` factory before the mock.
  const contextModule = await import("@/app/context");
  const config = await import("@/config");
  const discovery = await import("@/chat/discovery");
  const context = contextModule.createAppContext({
    ...input,
    config: input.config ?? suiteConfig(config.loadConfig),
    env: input.env ?? process.env,
    paths: input.paths ?? discovery.resolveAppPaths(),
  });
  installForTest(contextModule.installAppContext, context);
  return context;
}

function suiteConfig(load: typeof loadConfig) {
  return load({
    env: process.env,
    options: { experimental: SUITE_EXPERIMENTAL },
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
