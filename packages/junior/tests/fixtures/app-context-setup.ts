import { afterAll, afterEach, beforeEach, onTestFinished, vi } from "vitest";
import type { AppContext } from "@/app/context";
import {
  appContextModuleLoaded,
  importAppContextModules,
  markAppContextModuleLoaded,
} from "./app-context-modules";

// A file of pure logic never loads the app context module, so it gets no
// context and does not load the app. This mock records the first load and
// returns the real module. Vitest keeps a mocked module across a module
// reset, so it unmocks: a reset then loads a new copy. A test whose body
// loads the module first gets its context here.
vi.mock("@/app/context", async (importOriginal) => {
  markAppContextModuleLoaded();
  vi.doUnmock("@/app/context");
  const contextModule = await importOriginal<typeof import("@/app/context")>();
  if (testRunning) {
    const modules = await importAppContextModules(contextModule).catch(
      () => undefined,
    );
    if (modules) installTestContext(modules);
  }
  return contextModule;
});

// Each test gets its own context unless its file installed one, such as with
// createApp in `beforeAll`. It builds on its first read, after the env that a
// test sets, like the suite config. A test that resets modules installs its
// own with `useFreshAppContext()`.
let testContext: AppContext | undefined;
let built: AppContext | undefined;
let fileContext: AppContext | undefined;
// Set when this file's modules can build a context, so the hooks below skip
// a file that mocks `@/app/context`.
let installable = false;
// Set from the first hook of a test to its end.
let testRunning = false;

beforeEach(async () => {
  testContext = undefined;
  built = undefined;
  testRunning = true;
  if (!appContextModuleLoaded()) return;
  // A file whose mocks leave out a module of the context gets no context, and
  // `getAppContext()` then fails in its tests.
  const modules = await importAppContextModules().catch(() => undefined);
  if (modules) installTestContext(modules);
});

function installTestContext(
  modules: Awaited<ReturnType<typeof importAppContextModules>>,
) {
  installable = true;
  onTestFinished(releaseTestContexts);
  fileContext = modules.install(undefined);
  if (fileContext) {
    modules.install(fileContext);
    return;
  }
  testContext = new Proxy({} as AppContext, {
    get: (_target, key) => (built ??= modules.build())[key as keyof AppContext],
  });
  modules.install(testContext);
}

afterEach(() => {
  testRunning = false;
});

// Close the context of the test and any context that the test installed,
// such as with createApp, then put back the file's context. It runs after
// fixture teardown, which can still use the context that its fixture built.
// A context closes while installed, because its background work, such as
// title generation, reads it, and that work ends in the test that started it.
async function releaseTestContexts() {
  const { installAppContext } = await import("@/app/context");
  // Read the installed context and leave it installed.
  const current = installAppContext(undefined);
  installAppContext(current);
  const contexts = new Set([
    current === testContext || current === fileContext ? undefined : current,
    built,
  ]);
  try {
    for (const context of contexts) await context?.close();
  } finally {
    testContext = undefined;
    built = undefined;
    installAppContext(fileContext);
  }
}

// Release the file's context. It closes while installed, like a test's.
// Files in a worker can share modules, so the next file then starts with no
// context.
afterAll(async () => {
  if (!installable) return;
  installable = false;
  const { installAppContext } = await import("@/app/context");
  const current = installAppContext(undefined);
  installAppContext(current);
  fileContext = undefined;
  try {
    await current?.close();
  } finally {
    installAppContext(undefined);
  }
});
