import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import { createPluginCache } from "@/chat/plugins/cache";
import { credentialContextForActor } from "@/chat/credentials/context";
import { createPluginEgress } from "@/chat/egress/plugin";
import { logWarn } from "@/chat/logging";
import { pluginConfigValues } from "@/chat/plugins/base-plugin-context";
import { createPluginLogger } from "@/chat/plugins/logging";

const TITLE_CONTEXT_TIMEOUT_MS = 5_000;
const TITLE_CONTEXT_MAX_LINES = 5;
const TITLE_CONTEXT_LINE_MAX_LENGTH = 200;
const THREAD_TITLE_SYSTEM_ACTOR = {
  platform: "system",
  name: "conversation-title",
} as const;

export async function getPluginThreadTitleContext(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog">,
  args: {
    configuration: Record<string, unknown>;
    text: string;
  },
): Promise<string[]> {
  const signal = AbortSignal.timeout(TITLE_CONTEXT_TIMEOUT_MS);
  const egress = createPluginEgress(app, {
    credentialContext: credentialContextForActor(THREAD_TITLE_SYSTEM_ACTOR),
    pluginAuth: { async handleAuthRequired() {} },
  });
  const timedOut = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
  timedOut.catch(() => undefined);
  const results = await Promise.all(
    // oxlint-disable-next-line junior/bounded-fan-out -- One hook per installed plugin, under one deadline.
    app.plugins.map(async (plugin) => {
      const hook = plugin.hooks?.threadTitleContext;
      if (!hook) return [];
      try {
        const lines = await Promise.race([
          hook({
            config: pluginConfigValues(
              plugin.manifest.name,
              args.configuration,
            ),
            db: app.sql.db(),
            egress,
            log: createPluginLogger(plugin.manifest.name),
            plugin: { name: plugin.manifest.name },
            cache: createPluginCache(app, plugin.manifest.name),
            signal,
            text: args.text,
          }),
          timedOut,
        ]);
        return Array.isArray(lines) ? lines : [];
      } catch (error) {
        logWarn("plugin.conversation_title_context.hook.failed", {
          "app.plugin.name": plugin.manifest.name,
          "exception.message":
            error instanceof Error ? error.message : String(error),
        });
        return [];
      }
    }),
  );
  return results
    .flat()
    .filter((line): line is string => typeof line === "string")
    .map((line) =>
      line.replace(/\s+/g, " ").trim().slice(0, TITLE_CONTEXT_LINE_MAX_LENGTH),
    )
    .filter(Boolean)
    .slice(0, TITLE_CONTEXT_MAX_LINES);
}
