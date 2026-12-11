import type { AppContext } from "@/app/context-types";
import { createPluginCache } from "@/chat/plugins/cache";
import { credentialContextForActor } from "@/chat/credentials/context";
import { createPluginEgress } from "@/chat/egress/plugin";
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
import { createPluginConversationAnnotations } from "@/chat/plugins/annotations";
import { createPluginConversationChanges } from "@/chat/plugins/conversation-changes";
import { createPluginLogger } from "@/chat/plugins/logging";
import { createPluginEmbedder } from "@/chat/plugins/model";
import { createPluginState } from "@/chat/plugins/state";
import { createPluginUsers } from "@/chat/plugins/viewer";
import type { ShowInboxItem } from "@/inbox/changes";
import { createPluginInboxItems } from "@/inbox/plugin";
import type { SendPluginTask } from "@/chat/plugins/task-runner";
import { createPluginTaskStarter } from "@/chat/plugins/task-start";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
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
  name: "heartbeat",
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

/** Verify, persist, and enqueue one idempotent agent dispatch. */
async function dispatch(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    conversationWorkQueue: ConversationWorkQueue;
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

/** Build the plugin-scoped heartbeat context that gates durable dispatch access. */
export function createHeartbeatContext(args: {
  app: AppContext;
  conversationWorkQueue: ConversationWorkQueue;
  dispatchForIdentity: IdentityDispatcher;
  /** Already bound to the plugin. */
  events: EventPublisher;
  nowMs: number;
  plugin: string | PluginRegistration;
  /** Shows an Inbox item that the heartbeat changed. */
  showInboxItem?: ShowInboxItem | undefined;
  /** Sends the tasks that the heartbeat starts. */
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
    annotations: createPluginConversationAnnotations({
      db: () => args.app.sql.db(),
      plugin: pluginName,
    }),
    cache: createPluginCache(args.app, pluginName),
    codeChanges: createPluginCodeChanges(args.app, pluginName),
    conversationChanges: createPluginConversationChanges(args.app, {
      plugin: pluginName,
      show: args.showInboxItem ?? (async () => {}),
    }),
    nowMs: args.nowMs,
    db: args.app.sql.db(),
    egress: createPluginEgress(args.app, {
      credentialContext: credentialContextForActor(HEARTBEAT_SYSTEM_ACTOR),
      // No person waits on a heartbeat, so nobody is asked to authorize.
      pluginAuth: { async handleAuthRequired() {} },
    }),
    embedder: createPluginEmbedder(args.app.config, pluginName),
    events: args.events,
    inboxItems: {
      forConversation: (conversationId) =>
        createPluginInboxItems(args.app, {
          conversationId,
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
        // Count every attempt, so one heartbeat cannot make unbounded Slack
        // lookups for people who do not match.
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

// Also the signed credential binding label of event automations.
const EVENT_AUTOMATION_PLUGIN = "junior";

/** The dispatch id of an event automation run, which is also its run id. */
export function eventAutomationDispatchId(idempotencyKey: string): string {
  return buildDispatchId(EVENT_AUTOMATION_PLUGIN, idempotencyKey);
}

/** Create and enqueue one core-owned event automation dispatch. */
export async function dispatchEventAutomation(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    automationId: string;
    conversationWorkQueue: ConversationWorkQueue;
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
      // An event automation run id is its dispatch id.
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

/** Create and enqueue one core-owned scheduled automation dispatch. */
export async function dispatchScheduledAutomation(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    automationId: string;
    conversationWorkQueue: ConversationWorkQueue;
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
  // Also the signed credential binding label. A rename breaks existing task
  // credentials.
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
      // A scheduled automation run id is its idempotency key.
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

/** Read the bounded outcome for one core-owned scheduled automation dispatch. */
export async function getScheduledAutomationDispatch(
  app: Pick<AppContext, "state">,
  id: string,
) {
  return await getPluginDispatchProjection(app, { plugin: "scheduler", id });
}
