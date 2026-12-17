import type { AppContext } from "@/app/context-types";
import { AI_GATEWAY_API_KEY_ENV } from "@/config/ai-gateway";

export type PluginEnvSource = Pick<AppContext, "config">;

export function pluginEnvValue(
  app: PluginEnvSource,
  name: string,
): string | undefined {
  if (name === AI_GATEWAY_API_KEY_ENV) {
    return app.config.aiGateway.apiKey;
  }
  return app.config.pluginEnv[name]?.trim() || undefined;
}
