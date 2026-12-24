import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type {
  ParentAgentField,
  PluginRegistration,
} from "@sentry/junior-plugin-api";
import { getRegistrations } from "@/chat/plugins/registrations";
import { basePluginContext } from "@/chat/plugins/base-plugin-context";

type RegisteredParentAgentField = {
  field: ParentAgentField;
  plugin: PluginRegistration;
};

export function parentAgentFields(
  app: Pick<PluginsContext, "plugins" | "coreRegistrations">,
): Map<string, RegisteredParentAgentField> {
  return new Map(
    getRegistrations(app).flatMap((plugin) => {
      const field = plugin.hooks?.parentAgentField?.();
      return field ? [[plugin.manifest.name, { field, plugin }] as const] : [];
    }),
  );
}

export async function loadParentAgentFields(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  args: {
    threadId: string;
    parentThreadId: string;
  },
): Promise<Record<string, unknown>> {
  const entries = await Promise.all(
    // oxlint-disable-next-line junior/bounded-fan-out -- One call for each registered plugin.
    [...parentAgentFields(app)].map(async ([name, { field, plugin }]) => {
      const value = await field.load({
        ...basePluginContext(app, plugin),
        threadId: args.threadId,
        parentThreadId: args.parentThreadId,
      });
      return [name, value] as const;
    }),
  );
  return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
}
