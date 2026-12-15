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

export interface TestAppContextInput extends Partial<
  Omit<AppContextInput, "paths">
> {
  paths?: Partial<AppPaths>;
  options?: ConfigInput;
  env?: Env;
}

export function useAppContext(
  input: TestAppContextInput | (() => TestAppContextInput) = {},
): () => AppContext {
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

export async function createFreshAppContext(
  input: TestAppContextInput = {},
): Promise<AppContext> {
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
    sandboxProvider: input.sandboxProvider ?? modules.createSandboxProvider,
    paths: { ...modules.resolveAppPaths(), ...paths },
    config,
  });
}

function closeWithTest(context: AppContext): AppContext {
  onTestFinished(() => context.close());
  return context;
}
