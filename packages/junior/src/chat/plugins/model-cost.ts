import type { AppContext } from "@/app/context-types";
import { pluginModelCostEventNames } from "@sentry/junior-plugin-api";
import { runBestEffort } from "@/chat/logging";
import type { PluginModelCostRecorder } from "@/chat/plugins/model";

export type PluginModelCostSource = keyof typeof pluginModelCostEventNames;

export function createPluginModelCostRecorder(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    pluginName: string;
    source: PluginModelCostSource;
    toolName?: string;
    turnId?: string;
  },
): PluginModelCostRecorder {
  return async ({ costUsd, modelRole }) => {
    await runBestEffort(
      async () => {
        await app.stores.events.append(
          args.conversationId,
          [
            {
              createdAtMs: Date.now(),
              data: {
                type: "structured_event",
                namespace: args.pluginName,
                name: pluginModelCostEventNames[args.source],
                version: 1,
                ...(args.turnId ? { turnId: args.turnId } : undefined),
                content: {
                  costUsd,
                  modelRole,
                  ...(args.toolName ? { toolName: args.toolName } : undefined),
                },
              },
            },
          ],
          { activity: "preserve" },
        );
      },
      "plugin.model_cost.record.failed",
      {
        "app.plugin.name": args.pluginName,
        "gen_ai.tool.name": args.toolName,
      },
    );
  };
}
