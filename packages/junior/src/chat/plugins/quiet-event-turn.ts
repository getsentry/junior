import type { AppContext } from "@/app/context-types";
import { logWarn } from "@/chat/logging";
import { coreRegistrations } from "@/chat/plugins/core-registrations";
import { basePluginContext } from "@/chat/plugins/hook-context";
import { runPluginHooksAtOnce } from "@/chat/plugins/hook-runner";

/**
 * Whether a plugin's `quietEventStartsTurn` hook says that this Quiet Event
 * must start a Turn in the Conversation. A hook that fails counts as yes:
 * an extra Turn costs less than work that never resumes.
 */
export async function quietEventStartsTurn(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  input: { conversationId: string; eventType: string; terminal: boolean },
): Promise<boolean> {
  const outcomes = await runPluginHooksAtOnce(
    [...app.plugins, ...coreRegistrations(app)],
    (plugin) => {
      const hook = plugin.hooks?.quietEventStartsTurn;
      return (
        hook && (() => hook({ ...basePluginContext(app, plugin), ...input }))
      );
    },
  );
  return outcomes.some((outcome) => {
    if (!("error" in outcome)) return outcome.value;
    logWarn("plugin.quiet_event_turn.hook.failed", {
      "app.plugin.name": outcome.plugin.manifest.name,
      "app.event.event_type": input.eventType,
      "exception.message":
        outcome.error instanceof Error
          ? outcome.error.message
          : String(outcome.error),
    });
    return true;
  });
}
