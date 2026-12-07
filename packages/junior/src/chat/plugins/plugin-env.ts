import type { AppContext } from "@/app/context-types";
import { AI_GATEWAY_API_KEY_ENV } from "@/config/ai-gateway";

/** The app values that plugin manifest env vars resolve from. */
export type PluginEnvSource = Pick<AppContext, "config">;

/**
 * Read a plugin manifest env var, such as an OAuth client secret, from the env
 * that the app loaded with its config. Returns nothing for an unset or blank
 * value.
 */
export function pluginEnvValue(
  app: PluginEnvSource,
  name: string,
): string | undefined {
  // Model calls read this key from config, so plugins read the same value.
  if (name === AI_GATEWAY_API_KEY_ENV) {
    return app.config.aiGateway.apiKey;
  }
  return app.config.pluginEnv[name]?.trim() || undefined;
}
