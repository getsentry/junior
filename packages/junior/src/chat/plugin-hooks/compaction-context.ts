import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import { promptMessageSchema } from "@sentry/junior-plugin-api";
import { getRegistrations } from "@/chat/plugins/registrations";
import { basePluginContext } from "@/chat/plugins/base-plugin-context";
import { runPluginHooksAtOnce } from "@/chat/plugin-hooks/hook-runner";
import type { PluginPromptContributionContext } from "@/chat/plugins/prompt";
import { renderPluginContextSection } from "@/chat/plugin-hooks/prompt-contributions";

export async function appendPluginCompactionContext(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  summaryText: string,
  threadId: string,
): Promise<string> {
  const outcomes = await runPluginHooksAtOnce(
    getRegistrations(app),
    (plugin) => {
      const hook = plugin.hooks?.compactionContext;
      return (
        hook && (() => hook({ ...basePluginContext(app, plugin), threadId }))
      );
    },
  );
  const contributions: PluginPromptContributionContext[] = [];
  for (const outcome of outcomes) {
    if ("error" in outcome) throw outcome.error;
    const pluginName = outcome.plugin.manifest.name;
    for (const [index, value] of (outcome.value ?? []).entries()) {
      contributions.push({
        id: `compactionContext:${index}`,
        pluginName,
        text: promptMessageSchema.parse(value).text,
      });
    }
  }
  const section = renderPluginContextSection(contributions);
  return section ? `${summaryText}\n\n${section}` : summaryText;
}
