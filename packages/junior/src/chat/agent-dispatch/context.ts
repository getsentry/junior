import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import { createPluginCache } from "@/chat/plugins/cache";
import type {
  EventPublisher,
  HeartbeatHookContext,
  PluginRegistration,
} from "@sentry/junior-plugin-api";
import {
  bindScheduledAutomationCredentialSubject,
  bindSlackDirectCredentialSubject,
} from "@/chat/credentials/subject";
import { createPluginThreadAnnotations } from "@/threads/annotations";
import { createPluginLogger } from "@/chat/plugins/logging";
import { createPluginEmbedder } from "@/chat/plugin-hooks/model";
import { createPluginState } from "@/chat/plugin-hooks/state";
import { createPluginUsers } from "@/chat/identities/viewer";
import type { SendPluginTask } from "@/chat/plugins/task-queue";
import { createPluginTaskStarter } from "@/chat/plugin-hooks/task-start";
import {
  createOrGetDispatch,
  getPluginDispatchProjection,
  isTerminalDispatchStatus,
} from "@/chat/dispatches/store";
import type { IdentityDispatcher } from "@/chat/plugin-hooks/routes";
import { enqueueAgentDispatch } from "./work";
import type {
  BoundDispatchOptions,
  SlackDispatchOptions,
} from "@/chat/dispatches/types";
import {
  validateDispatchOptions,
  verifyDispatchCredentialSubjectAccess,
} from "./validation";

const MAX_DISPATCHES_PER_HEARTBEAT = 25;

function bindDispatchCredentialSubject(
  app: Pick<BaseContext, "config">,
  options: SlackDispatchOptions,
  plugin: string,
): BoundDispatchOptions {
  const { credentialSubject, ...baseOptions } = options;
  if (!credentialSubject) {
    return { ...baseOptions, source: { kind: "plugin_dispatch" } };
  }
  if ("binding" in credentialSubject) {
    throw new Error("Dispatch credentialSubject binding is runtime-owned");
  }

  const boundSubject =
    credentialSubject.allowedWhen === "scheduled-automation"
      ? bindScheduledAutomationCredentialSubject(app, {
          plugin,
          subject: credentialSubject,
        })
      : bindSlackDirectCredentialSubject(app, {
          channelId: options.destination.channelId,
          teamId: options.destination.teamId,
          subject: credentialSubject,
        });
  if (!boundSubject) {
    throw new Error("Dispatch credentialSubject is not valid for this action");
  }

  return {
    ...baseOptions,
    credentialSubject: boundSubject,
    source: { kind: "plugin_dispatch" },
  };
}

export async function dispatchAgent(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins"> &
    CoreHooksContext,
  args: {
    nowMs: number;
    options: BoundDispatchOptions;
    plugin: string;
  },
) {
  await verifyDispatchCredentialSubjectAccess(app, args.options, args.plugin);
  const result = await createOrGetDispatch(app, {
    plugin: args.plugin,
    options: args.options,
    nowMs: args.nowMs,
  });
  if (!isTerminalDispatchStatus(result.record.status)) {
    await enqueueAgentDispatch(app, result.record, {
      nowMs: args.nowMs,
    });
  }
  return {
    id: result.record.id,
    status: result.status,
  };
}

export function createHeartbeatContext(args: {
  app: EngineAppContext;
  dispatchForIdentity: IdentityDispatcher;
  events: EventPublisher;
  nowMs: number;
  plugin: string | PluginRegistration;
  sendPluginTask: SendPluginTask;
}): HeartbeatHookContext {
  const pluginName =
    typeof args.plugin === "string" ? args.plugin : args.plugin.manifest.name;
  let dispatchCount = 0;
  const assertDispatchBudget = () => {
    if (dispatchCount >= MAX_DISPATCHES_PER_HEARTBEAT) {
      throw new Error("Plugin heartbeat exceeded the dispatch limit");
    }
  };
  return {
    plugin: { name: pluginName },
    annotations: createPluginThreadAnnotations({
      db: () => args.app.sql.db(),
      plugin: pluginName,
    }),
    cache: createPluginCache(args.app, pluginName),
    codeChanges: args.app.pluginServices.codeChanges(pluginName),
    threadChanges: args.app.pluginServices.threadChanges(pluginName),
    nowMs: args.nowMs,
    db: args.app.sql.db(),
    embedder: createPluginEmbedder(args.app.config, pluginName),
    events: args.events,
    inboxItems: {
      forThread: (threadId) =>
        args.app.pluginServices.inboxItems(pluginName, threadId),
    },
    state: createPluginState(args.app, pluginName),
    tasks: createPluginTaskStarter({
      plugin: pluginName,
      send: args.sendPluginTask,
      tasks: typeof args.plugin === "string" ? undefined : args.plugin.tasks,
    }),
    users: createPluginUsers(args.app, pluginName),
    log: createPluginLogger(pluginName),
    agent: {
      async dispatch(options) {
        validateDispatchOptions(options);
        const dispatchOptions = bindDispatchCredentialSubject(
          args.app,
          options,
          pluginName,
        );
        assertDispatchBudget();
        const result = await dispatchAgent(args.app, {
          nowMs: args.nowMs,
          options: dispatchOptions,
          plugin: pluginName,
        });
        dispatchCount += 1;
        return result;
      },
      async dispatchForIdentity(options) {
        assertDispatchBudget();
        dispatchCount += 1;
        return await args.dispatchForIdentity(pluginName, options);
      },
      async get(id) {
        return await getPluginDispatchProjection(args.app, {
          plugin: pluginName,
          id,
        });
      },
    },
  };
}
