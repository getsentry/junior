import { onTestFinished } from "vitest";
import {
  getAppContext,
  installAppContext,
  type AppContext,
} from "@/app/context";
import type { ChatConfig } from "@/chat/config";
import { createQueueProvider } from "@/chat/queue/provider";
import { loadConfig, type ConfigInput } from "@/config";
import type { Env } from "@/config/fields";
import { SUITE_EXPERIMENTAL } from "./suite-experimental";

/**
 * Give the installed context new config for the current test, resolved like
 * createApp does: options over `process.env` over defaults. `env` sets or
 * unsets vars over `process.env`, for tests of env parsing. Experimental
 * features default to the suite's. The context keeps its plugins, database,
 * and state, so a test can set config after it stored data or built an app.
 */
export function useConfig(
  options: ConfigInput = {},
  env: Env = {},
): AppContext {
  const resolvedEnv = { ...process.env, ...env };
  return installConfig(
    loadConfig({
      env: resolvedEnv,
      options: { experimental: SUITE_EXPERIMENTAL, ...options },
    }),
    resolvedEnv,
  );
}

/**
 * Replace groups of the installed context's config for the current test,
 * for example after createApp built its context.
 */
export function patchConfig(patch: Partial<ChatConfig>): AppContext {
  const current = getAppContext();
  return installConfig({ ...current.config, ...patch }, current.env);
}

// The config comes back when the test ends. The queue provider holds no
// connection, so it follows the new config. A context that the test built
// after this one, such as with createApp, stays installed, so the teardown
// of whoever built it still finds and closes it.
function installConfig(config: ChatConfig, env: Readonly<Env>): AppContext {
  const current = getAppContext();
  const configured: AppContext = {
    ...current,
    config,
    env,
    queue: createQueueProvider(config),
    // The context that this one configures owns its services and closes them.
    close: async () => {},
  };
  installAppContext(configured);
  onTestFinished(() => {
    const installed = installAppContext(undefined);
    installAppContext(installed === configured ? current : installed);
  });
  return configured;
}
