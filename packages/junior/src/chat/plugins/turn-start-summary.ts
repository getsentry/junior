import type {
  PluginRegistration,
  TurnStartSummary,
  TurnStartSummaryHookContext,
} from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { basePluginContext } from "@/chat/plugins/hook-context";
import { runPluginHooksAtOnce } from "@/chat/plugins/hook-runner";

export async function findTurnStartSummary(
  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state" | "stores">,
  registrations: readonly PluginRegistration[],
  turn: Pick<TurnStartSummaryHookContext, "modelId" | "threadId" | "turnId">,
): Promise<TurnStartSummary | undefined> {
  const outcomes = await runPluginHooksAtOnce(registrations, (plugin) => {
    const hook = plugin.hooks?.turnStartSummary;
    return hook && (() => hook({ ...basePluginContext(app, plugin), ...turn }));
  });
  for (const outcome of outcomes) {
    if ("error" in outcome) throw outcome.error;
  }
  return outcomes.flatMap((outcome) =>
    "value" in outcome && outcome.value ? [outcome.value] : [],
  )[0];
}
