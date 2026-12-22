import type { AppContext } from "@/app/context-types";
import type {
  ThreadEventPresentation,
  PluginThreadEventDefinition,
  PluginThreadEvents,
  PluginThreadEventValue,
  PluginRegistration,
} from "@sentry/junior-plugin-api";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { getRegistrations } from "@/chat/plugins/hooks/registry";

function registeredDefinition(
  plugin: PluginRegistration,
  value: PluginThreadEventValue,
): PluginThreadEventDefinition | undefined {
  return plugin.threadEvents?.find(
    (definition) => definition === value.definition,
  );
}

function eventIdentityVersion(
  plugin: PluginRegistration,
  definition: PluginThreadEventDefinition,
): number {
  let version = definition.version;
  for (const candidate of plugin.threadEvents ?? []) {
    if (candidate.eventName === definition.eventName) {
      version = Math.min(version, candidate.version);
    }
  }
  return version;
}

export function createPluginThreadEvents(
  app: Pick<AppContext, "stores">,
  args: {
    threadId: string;
    operationId: string;
    plugin: PluginRegistration;
    turnId: string;
  },
): PluginThreadEvents {
  return {
    async emit(value) {
      const definition = registeredDefinition(args.plugin, value);
      if (!definition) {
        throw new Error(
          `Plugin "${args.plugin.manifest.name}" cannot emit an unregistered conversation event.`,
        );
      }
      const content = definition.parse(value.data);
      const identityVersion = eventIdentityVersion(args.plugin, definition);
      await app.stores.events.append(
        args.threadId,
        [
          {
            createdAtMs: Date.now(),
            idempotencyKey:
              `plugin:${args.plugin.manifest.name}:operation:${args.operationId}:` +
              `event:${definition.eventName}@${identityVersion}`,
            data: {
              type: "structured_event",
              namespace: args.plugin.manifest.name,
              name: definition.eventName,
              version: definition.version,
              turnId: args.turnId,
              content,
            },
          },
        ],
        { activity: "preserve" },
      );
    },
  };
}

export function renderPluginThreadEvent(
  app: Pick<
    AppContext,
    "apns" | "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    content: Record<string, unknown>;
    name: string;
    namespace: string;
    version: number;
  },
): ThreadEventPresentation | undefined {
  const plugin = getRegistrations(app).find(
    (candidate) => candidate.manifest.name === args.namespace,
  );
  const definition = plugin?.threadEvents?.find(
    (candidate) =>
      candidate.eventName === args.name && candidate.version === args.version,
  );
  if (!definition) return undefined;
  return definition.renderEvent(definition.parse(args.content));
}
