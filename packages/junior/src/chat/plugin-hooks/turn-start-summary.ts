import type {
  TurnStartSummaryOffer,
  TurnStartSummaryHookContext,
} from "@sentry/junior-plugin-api";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import { basePluginContext } from "@/chat/plugins/base-plugin-context";
import { runPluginHooksAtOnce } from "@/chat/plugin-hooks/hook-runner";

export async function findTurnStartSummary(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  turn: Pick<TurnStartSummaryHookContext, "modelId" | "threadId" | "turnId">,
): Promise<TurnStartSummaryOffer | undefined> {
  const outcomes = await runPluginHooksAtOnce(
    [...app.plugins, ...app.coreRegistrations],
    (plugin) => {
      const hook = plugin.hooks?.turnStartSummary;
      return (
        hook && (() => hook({ ...basePluginContext(app, plugin), ...turn }))
      );
    },
  );
  for (const outcome of outcomes) {
    if ("error" in outcome) throw outcome.error;
  }
  return outcomes.flatMap((outcome) =>
    "value" in outcome && outcome.value ? [outcome.value] : [],
  )[0];
}
