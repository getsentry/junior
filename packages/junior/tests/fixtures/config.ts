import { onTestFinished } from "vitest";
import { installAppContext, type AppContext } from "@/app/context";
import type { ChatConfig } from "@/chat/config";
import { createQueueProvider } from "@/chat/queue/provider";
import { loadConfig, type ConfigInput } from "@/config";
import type { Env } from "@/config/fields";
import { SUITE_EXPERIMENTAL } from "./suite-experimental";

/**
 * Install a copy of `app` with new config for the current test, resolved
 * like createApp does: options over `process.env` over defaults. `env` sets
 * or unsets vars over `process.env`, for tests of env parsing. Experimental
 * features default to the suite's. The copy keeps its plugins, database, and
 * state, so a test can set config after it stored data or built an app.
 */
export function useConfig(
  app: AppContext,
  options: ConfigInput = {},
  env: Env = {},
): AppContext {
  const resolvedEnv = { ...process.env, ...env };
  return installConfig(
    app,
    loadConfig({
      env: resolvedEnv,
      options: { experimental: SUITE_EXPERIMENTAL, ...options },
    }),
    resolvedEnv,
  );
}

/**
 * Install a copy of `app` with groups of its config replaced for the
 * current test, for example after createApp built its context.
 */
export function patchConfig(
  app: AppContext,
  patch: Partial<ChatConfig>,
): AppContext {
  return installConfig(app, { ...app.config, ...patch }, app.env);
}

// The config comes back when the test ends. The queue provider holds no
// connection, so it follows the new config. A context that the test built
// after this one, such as with createApp, stays installed, so the teardown
// of whoever built it still finds and closes it.
function installConfig(
  app: AppContext,
  config: ChatConfig,
  env: Readonly<Env>,
): AppContext {
  const configured: AppContext = {
    ...app,
    config,
    env,
    queue: createQueueProvider(config),
    // The context that this one configures owns its services and closes them.
    close: async () => {},
  };
  installAppContext(configured);
  onTestFinished(() => {
    const installed = installAppContext(undefined);
    installAppContext(installed === configured ? app : installed);
  });
  return configured;
}
