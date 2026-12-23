import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import {
  bindEventAutomationCredentialSubject,
  bindScheduledAutomationCredentialSubject,
} from "@/chat/credentials/subject";
import { dispatchAgent } from "@/chat/agent-dispatch/context";
import {
  buildDispatchId,
  getPluginDispatchProjection,
} from "@/chat/agent-dispatch/store";
import type {
  BoundDispatchOptions,
  SlackDispatchOptions,
} from "@/chat/agent-dispatch/types";
import { validateDispatchOptions } from "@/chat/agent-dispatch/validation";

const EVENT_AUTOMATION_PLUGIN = "junior";

export function eventAutomationDispatchId(idempotencyKey: string): string {
  return buildDispatchId(EVENT_AUTOMATION_PLUGIN, idempotencyKey);
}

export async function dispatchEventAutomation(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins"> &
    CoreHooksContext,
  args: {
    automationId: string;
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
  return await dispatchAgent(app, {
    nowMs: args.nowMs,
    options,
    plugin,
  });
}

export async function dispatchScheduledAutomation(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins"> &
    CoreHooksContext,
  args: {
    automationId: string;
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
  return await dispatchAgent(app, {
    nowMs: args.nowMs,
    options,
    plugin,
  });
}

export async function getScheduledAutomationDispatch(
  app: Pick<BaseContext, "state">,
  id: string,
) {
  return await getPluginDispatchProjection(app, { plugin: "scheduler", id });
}
