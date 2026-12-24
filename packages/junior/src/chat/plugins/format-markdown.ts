import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import { getConfigDefaults } from "@/chat/configuration/defaults";
import { logWarn } from "@/chat/logging";
import { pluginConfigValues } from "@/chat/plugins/base-plugin-context";

export interface PluginMarkdownFormat {
  configuration?: Record<string, unknown> | undefined;
  mentions?: ReadonlyMap<string, string> | undefined;
  platform?: "slack" | "web";
}

export function applyPluginFormatMarkdown(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "plugins">,
  text: string,
  format: PluginMarkdownFormat = {},
): string {
  const resolved = { ...getConfigDefaults(app), ...format.configuration };
  const platform = format.platform ?? "slack";
  const mention = ({
    provider,
    handle,
  }: {
    provider: string;
    handle: string;
  }) =>
    platform === "slack"
      ? format.mentions?.get(`${provider}:${handle}`.toLowerCase())
      : undefined;
  let transformed = text;
  for (const plugin of app.plugins) {
    const hook = plugin.hooks?.formatMarkdown;
    if (!hook) {
      continue;
    }
    try {
      const next = hook({
        config: pluginConfigValues(plugin.manifest.name, resolved),
        mention,
        text: transformed,
      });
      if (typeof next === "string") {
        transformed = next;
      }
    } catch (error) {
      logWarn("plugin.format_markdown.hook.failed", {
        "app.plugin.name": plugin.manifest.name,
        "exception.message":
          error instanceof Error ? error.message : String(error),
      });
    }
  }
  return transformed;
}
