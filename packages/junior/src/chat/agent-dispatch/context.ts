import type { AppContext } from "@/app/context-types";
import { createPluginCache } from "@/chat/plugins/cache";
import type {
  EventPublisher,
  HeartbeatHookContext,
  PluginRegistration,
} from "@sentry/junior-plugin-api";
import {
  bindEventAutomationCredentialSubject,
  bindScheduledAutomationCredentialSubject,
  bindSlackDirectCredentialSubject,
} from "@/chat/credentials/subject";
import { createPluginCodeChanges } from "@/chat/code/plugin-code-changes";
import { credentialContextForActor } from "@/chat/credentials/context";
import { createPluginEgress } from "@/chat/egress/plugin";
import { createPluginDirectoryGroups } from "@/directory-groups/plugin";
import { createPluginThreadAnnotations } from "@/chat/plugins/annotations";
import { createPluginThreadChanges } from "@/chat/plugins/thread-changes";
import { createPluginLogger } from "@/chat/plugins/logging";
import { createPluginEmbedder } from "@/chat/plugins/model";
import { createPluginState } from "@/chat/plugins/state";
import { createPluginUsers } from "@/chat/plugins/viewer";
import type { ShowInboxItem } from "@/inbox/changes";
import { createPluginInboxItems } from "@/inbox/plugin";
import type { SendPluginTask } from "@/chat/plugins/task-runner";
import { createPluginTaskStarter } from "@/chat/plugins/task-start";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import {
  buildDispatchId,
  createOrGetDispatch,
  getPluginDispatchProjection,
  isTerminalDispatchStatus,
} from "./store";
import type { IdentityDispatcher } from "./identity";
import { enqueueAgentDispatch } from "./work";
import type { BoundDispatchOptions, SlackDispatchOptions } from "./types";
import {
  validateDispatchOptions,
  verifyDispatchCredentialSubjectAccess,
} from "./validation";

const MAX_DISPATCHES_PER_HEARTBEAT = 25;
const HEARTBEAT_SYSTEM_ACTOR = {
  platform: "system",
  name: "plugin-heartbeat",
} as const;

function bindDispatchCredentialSubject(
  app: Pick<AppContext, "config">,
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

async function dispatch(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    conversationWorkQueue: ThreadWorkQueue;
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
      queue: args.conversationWorkQueue,
      nowMs: args.nowMs,
    });
  }
  return {
    id: result.record.id,
    status: result.status,
  };
}

export function createHeartbeatContext(args: {
  app: AppContext;
  conversationWorkQueue: ThreadWorkQueue;
  dispatchForIdentity: IdentityDispatcher;
  events: EventPublisher;
  nowMs: number;
  plugin: string | PluginRegistration;
  showInboxItem?: ShowInboxItem | undefined;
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
    codeChanges: createPluginCodeChanges(args.app, pluginName),
    directoryGroups: createPluginDirectoryGroups(args.app, {
      nowMs: args.nowMs,
      plugin: pluginName,
    }),
    egress: createPluginEgress(args.app, {
      credentialContext: credentialContextForActor(HEARTBEAT_SYSTEM_ACTOR),
      pluginAuth: { async handleAuthRequired() {} },
    }),
    threadChanges: createPluginThreadChanges(args.app, {
      plugin: pluginName,
      show: args.showInboxItem ?? (async () => {}),
    }),
    nowMs: args.nowMs,
    db: args.app.sql.db(),
    embedder: createPluginEmbedder(args.app.config, pluginName),
    events: args.events,
    inboxItems: {
      forThread: (threadId) =>
        createPluginInboxItems(args.app, {
          conversationId: threadId,
          plugin: pluginName,
          show: args.showInboxItem ?? (async () => {}),
        }),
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
        const result = await dispatch(args.app, {
          conversationWorkQueue: args.conversationWorkQueue,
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

const EVENT_AUTOMATION_PLUGIN = "junior";

export function eventAutomationDispatchId(idempotencyKey: string): string {
  return buildDispatchId(EVENT_AUTOMATION_PLUGIN, idempotencyKey);
}

export async function dispatchEventAutomation(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    automationId: string;
    conversationWorkQueue: ThreadWorkQueue;
    nowMs: number;
    options: Omit<SlackDispatchOptions, "credentialSubject"> & {
      credentialSubject?: {
        allowedWhen: "event-automation";
        taskId: string;
        type: "user";
        userId: string;
      };
    };
  },
) {
  const plugin = EVENT_AUTOMATION_PLUGIN;
  const { credentialSubject, outcomes, skill, ...unboundOptions } =
    args.options;
  validateDispatchOptions({ ...unboundOptions });
  const boundSubject = credentialSubject
    ? bindEventAutomationCredentialSubject(app, {
        plugin,
        subject: credentialSubject,
      })
    : undefined;
  if (credentialSubject && !boundSubject) {
    throw new Error("Dispatch credentialSubject is not valid for this action");
  }
  const options: BoundDispatchOptions = {
    ...unboundOptions,
    ...(outcomes !== undefined ? { outcomes } : undefined),
    ...(skill ? { skill } : undefined),
    ...(boundSubject ? { credentialSubject: boundSubject } : undefined),
    source: {
      kind: "event_automation",
      automationId: args.automationId,
      automationRunId: eventAutomationDispatchId(unboundOptions.idempotencyKey),
    },
  };
  return await dispatch(app, {
    conversationWorkQueue: args.conversationWorkQueue,
    nowMs: args.nowMs,
    options,
    plugin,
  });
}

export async function dispatchScheduledAutomation(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    automationId: string;
    conversationWorkQueue: ThreadWorkQueue;
    nowMs: number;
    options: Omit<SlackDispatchOptions, "credentialSubject"> & {
      credentialSubject?: {
        allowedWhen: "scheduled-automation";
        taskId: string;
        type: "user";
        userId: string;
      };
    };
  },
) {
  const plugin = "scheduler";
  const { credentialSubject, outcomes, skill, ...unboundOptions } =
    args.options;
  validateDispatchOptions({ ...unboundOptions });
  const boundSubject = credentialSubject
    ? bindScheduledAutomationCredentialSubject(app, {
        plugin,
        subject: credentialSubject,
      })
    : undefined;
  if (credentialSubject && !boundSubject) {
    throw new Error("Dispatch credentialSubject is not valid for this action");
  }
  const options: BoundDispatchOptions = {
    ...unboundOptions,
    ...(outcomes !== undefined ? { outcomes } : undefined),
    ...(skill ? { skill } : undefined),
    ...(boundSubject ? { credentialSubject: boundSubject } : undefined),
    source: {
      kind: "scheduled_automation",
      automationId: args.automationId,
      automationRunId: unboundOptions.idempotencyKey,
    },
  };
  return await dispatch(app, {
    conversationWorkQueue: args.conversationWorkQueue,
    nowMs: args.nowMs,
    options,
    plugin,
  });
}

export async function getScheduledAutomationDispatch(
  app: Pick<AppContext, "state">,
  id: string,
) {
  return await getPluginDispatchProjection(app, { plugin: "scheduler", id });
}
