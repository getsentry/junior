import type { BaseContext } from "@/base-context";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import { createPluginCache } from "@/chat/plugins/cache";
import { createPluginLogger } from "@/chat/plugins/logging";

export function basePluginContext(
  app: Pick<BaseContext, "config" | "sql" | "state">,
  plugin: PluginRegistration,
) {
  const name = plugin.manifest.name;
  return {
    plugin: { name },
    cache: createPluginCache(app, name),
    log: createPluginLogger(name),
    db: app.sql.db(),
  };
}

export function pluginConfigValues(
  pluginName: string,
  configuration: Record<string, unknown>,
): Record<string, string> {
  const prefix = `${pluginName}.`;
  return Object.fromEntries(
    Object.entries(configuration).flatMap(([key, value]) =>
      key.startsWith(prefix) && typeof value === "string"
        ? [[key.slice(prefix.length), value]]
        : [],
    ),
  );
}
