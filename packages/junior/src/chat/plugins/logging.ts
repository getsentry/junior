import type { PluginLogger } from "@sentry/junior-plugin-api";
import { logException, logInfo, logWarn } from "@/chat/logging";
import { captureFeedback } from "@/chat/sentry";

/** Create the host logger exposed to plugin hooks. */
export function createPluginLogger(plugin: string): PluginLogger {
  return {
    feedback({ tags, ...input }) {
      captureFeedback({
        ...input,
        tags: { "app.plugin.name": plugin, ...tags },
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
