import type { AppContext } from "@/app/context";
import type { ChatConfig } from "@/chat/config";
import { createQueueProvider } from "@/chat/queue/provider";
import { loadConfig, type ConfigInput } from "@/config";
import type { Env } from "@/config/fields";
import { SUITE_EXPERIMENTAL } from "./suite-experimental";

/**
 * Return a copy of `app` with new config, resolved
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
  return withConfig(
    app,
    loadConfig({
      env: resolvedEnv,
      options: { experimental: SUITE_EXPERIMENTAL, ...options },
    }),
    resolvedEnv,
  );
}

/**
 * Return a copy of `app` with groups of its config replaced, for example
 * after createApp built its context.
 */
export function patchConfig(
  app: AppContext,
  patch: Partial<ChatConfig>,
): AppContext {
  return withConfig(app, { ...app.config, ...patch }, app.env);
}

// The queue provider holds no connection, so it follows the new config.
function withConfig(
  app: AppContext,
  config: ChatConfig,
  env: Readonly<Env>,
): AppContext {
  return {
    ...app,
    config,
    env,
    queue: createQueueProvider(config),
    // The context that this one configures owns its services and closes them.
    close: async () => {},
  };
}
