import type { PluginLogger } from "@sentry/junior-plugin-api";
import { logException, logInfo, logWarn } from "@/chat/logging";
import { metrics } from "@/chat/sentry";

/** Create the host logger exposed to plugin hooks. */
export function createPluginLogger(plugin: string): PluginLogger {
  return {
    count(name, value, attributes) {
      metrics.count(name, value, {
        attributes: { "app.plugin.name": plugin, ...attributes },
      });
    },
    info(message, metadata) {
      logInfo("plugin.log.info", {
        "app.log.message": message,
        "app.plugin.name": plugin,
        ...metadata,
      });
    },
    warn(message, metadata) {
      logWarn("plugin.log.warning", {
        "app.log.message": message,
        "app.plugin.name": plugin,
        ...metadata,
      });
    },
    error(message, metadata, cause) {
      logException(new Error(message, { cause }), "plugin.log.error", {
        "app.plugin.name": plugin,
        ...metadata,
      });
    },
  };
}
