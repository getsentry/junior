import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import type {
  PluginRegistration,
  PluginStartedTaskContext,
} from "@sentry/junior-plugin-api";
import { logException, withSpan } from "@/chat/logging";
import { createPluginThreadAnnotations } from "@/threads/annotations";
import { createPluginCache } from "@/chat/plugins/cache";
import { createPluginLogger } from "@/chat/plugins/logging";
import { createPluginState } from "@/chat/plugin-hooks/state";
import { createPluginUsers } from "@/chat/identities/viewer";
import { getRegistrations } from "@/chat/plugins/registrations";
import {
  type AppEventPublisher,
  createPluginEventPublisher,
} from "@/chat/plugin-hooks/routes";
import {
  PLUGIN_TASK_MAX_DELIVERIES,
  type StartedPluginTaskMessage,
} from "@/chat/plugins/task-queue";
import type { SendPluginTask } from "@/chat/plugins/task-queue";
import {
  createPluginTaskStarter,
  startedTaskDefinition,
} from "@/chat/plugin-hooks/task-start";

interface StartedTaskOptions {
  deliveryCount?: number | undefined;
  events: AppEventPublisher;
  sendPluginTask: SendPluginTask;
}

function startedTaskContext(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "pluginServices" | "plugins"> &
    SlackWorkspaceContext,
  plugin: PluginRegistration,
  name: string,
  payload: unknown,
  options: StartedTaskOptions,
): PluginStartedTaskContext {
  const pluginName = plugin.manifest.name;
  return {
    annotations: createPluginThreadAnnotations({
      db: () => app.sql.db(),
      plugin: pluginName,
    }),
    cache: createPluginCache(app, pluginName),
    codeChanges: app.pluginServices.codeChanges(pluginName),
    threadChanges: app.pluginServices.threadChanges(pluginName),
    db: app.sql.db(),
    events: createPluginEventPublisher(plugin, options.events),
    inboxItems: {
      forThread: (threadId) =>
        app.pluginServices.inboxItems(pluginName, threadId),
    },
    lastDelivery: (options.deliveryCount ?? 0) >= PLUGIN_TASK_MAX_DELIVERIES,
    log: createPluginLogger(pluginName),
    name,
    payload,
    plugin: { name: pluginName },
    state: createPluginState(app, pluginName),
    tasks: createPluginTaskStarter({
      plugin: pluginName,
      send: options.sendPluginTask,
      tasks: plugin.tasks,
    }),
    users: createPluginUsers(app, pluginName),
  };
}

export async function processStartedPluginTask(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "pluginServices" | "plugins"> &
    SlackWorkspaceContext &
    CoreHooksContext,
  message: StartedPluginTaskMessage,
  options: StartedTaskOptions,
): Promise<void> {
  const attributes = {
    "app.plugin.name": message.plugin,
    "app.plugin.task": message.name,
    "app.plugin.task.attempt": options.deliveryCount,
  };
  const plugin = getRegistrations(app).find(
    (candidate) => candidate.manifest.name === message.plugin,
  );
  const definition = startedTaskDefinition(plugin?.tasks, message.name);
  const payload = definition?.payload.safeParse(message.payload);
  if (!plugin || !definition || !payload?.success) {
    logException(
      new Error(
        `Plugin task "${message.plugin}.${message.name}" is not registered or cannot read its payload`,
        { cause: payload?.error },
      ),
      "plugin.task.failed",
      attributes,
    );
    return;
  }
  try {
    await withSpan(
      `plugin.task ${message.plugin}.${message.name}`,
      "plugin.task",
      {},
      async () => {
        await definition.run(
          startedTaskContext(app, plugin, message.name, payload.data, options),
        );
      },
      attributes,
    );
  } catch (error) {
    if ((options.deliveryCount ?? 0) < PLUGIN_TASK_MAX_DELIVERIES) {
      throw error;
    }
    logException(error, "plugin.task.failed", attributes);
  }
}
