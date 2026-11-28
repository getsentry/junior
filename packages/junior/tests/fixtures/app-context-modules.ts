import { inject } from "vitest";
import type { AppContext, AppContextInput } from "@/app/context";

/**
 * Load the app context modules that a dynamic import sees now, so a context
 * that `build` makes shares the test's `vi.doMock` calls, also after a module
 * reset. `build` makes it like createApp does, from the test's config, and
 * `install` puts it into that same module copy. Pass `contextModule` while
 * it loads, when importing it would wait on itself.
 */
export async function importAppContextModules(
  contextModule?: Pick<
    typeof import("@/app/context"),
    "createAppContext" | "installAppContext"
  >,
): Promise<{
  build: (input?: Partial<AppContextInput>) => AppContext;
  install: (context: AppContext | undefined) => AppContext | undefined;
}> {
  // Import one at a time: parallel imports can load a module that a test
  // mocks with an async `vi.doMock` factory before the mock.
  const { createAppContext, installAppContext } =
    contextModule ?? (await import("@/app/context"));
  const { getChatConfig } = await import("@/chat/config");
  const { resolveAppPaths } = await import("@/chat/discovery");
  return {
    build: (input = {}) =>
      createAppContext({
        config: getChatConfig(),
        env: process.env,
        paths: resolveAppPaths(),
        ...input,
      }),
    install: installAppContext,
  };
}

declare module "vitest" {
  export interface ProvidedContext {
    /** Test files share modules, so a file can use one it did not load. */
    sharedModules?: boolean;
  }
}

// Set when this file's code loads the app context module.
let contextModuleLoaded = false;

/** Record that the code under test loaded the app context module. */
export function markAppContextModuleLoaded(): void {
  contextModuleLoaded = true;
}

/**
 * Return whether the code under test can use the app context module: it
 * loaded it, or it shares the modules of earlier files.
 */
export function appContextModuleLoaded(): boolean {
  return contextModuleLoaded || inject("sharedModules") === true;
}
