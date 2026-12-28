import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { BaseContext } from "@/base-context";
import type { Identity, TaskOutcome } from "@sentry/junior-plugin-api";
import type { TaskOutcomeInput } from "@/chat/task-outcomes-schema";
import { completeText, type ThreadModelCost } from "@/chat/core-model";
import { sameDestination } from "@/chat/destination";
import {
  createEventAutomation,
  getEventAutomation,
} from "@/automations/events/store";
import type { EventAutomation } from "@/db/event-automation";
import { resolveUserTimezone } from "@/chat/identities/timezone";
import { logInfo } from "@/chat/logging";
import {
  compileScheduleIntent,
  ScheduleIntentError,
  type ScheduleIntent,
} from "@/automations/schedules/schedule-intent";
import { sanitizeScheduledAutomationPrincipal } from "@/automations/schedules/identity";
import {
  createScheduledAutomation,
  readScheduledAutomation,
} from "@/automations/schedules/tasks";
import { scheduledAutomationAttributes } from "@/automations/schedules/telemetry";
import { getThreadAccess } from "@/automations/schedules/tool-support";
import {
  SCHEDULED_AUTOMATION_SYSTEM_ACTOR,
  type ScheduledAutomationPrincipal,
} from "@/db/scheduled-automation";
import { resolveTaskTitle } from "@/threads/short-title";
import { requireSlackChannelMessageScope } from "@/chat/events/slack-channel-messages";
import { resolveTaskOutcomes } from "@/chat/task-outcomes";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { AutomationDestination } from "./creator";
import type { TaskCandidate } from "./read";
import {
  automationTaskDescription,
  type AutomationTask,
} from "@/db/automation-task";
import { automationIdForToolCall } from "./tool-support";

export interface AutomationCreator {
  identity: Identity;
  createdBy: ScheduledAutomationPrincipal;
}

export function requireAutomationCreator(
  identities: readonly Identity[],
  destination: AutomationDestination,
  kind: TaskCandidate["kind"],
  profile: { fullName?: string | undefined; userName?: string | undefined },
): AutomationCreator {
  const identity = identities.find(
    (candidate) =>
      candidate.provider === destination.platform &&
      candidate.providerTenantId === destination.teamId,
  );
  if (!identity) {
    throw new ToolInputError(
      `${kind === "scheduled" ? "Scheduled" : "Event"} automation creator identity is unavailable: the person has no account in the workspace of the destination. No change to the request can fix this until the person links that account.`,
    );
  }
  const fullName = profile.fullName ?? identity.displayName;
  const userName = profile.userName ?? identity.handle;
  return {
    identity,
    createdBy: sanitizeScheduledAutomationPrincipal({
      slackUserId: identity.providerSubjectId,
      ...(fullName ? { fullName } : undefined),
      ...(userName ? { userName } : undefined),
    }),
  };
}

export interface NewAutomation {
  creator: AutomationCreator;
  destination: AutomationDestination;
  visibility: "public" | "private" | undefined;
  operationKey: string;
  task: AutomationTask;
  trigger:
    | { type: "schedule"; schedule: ScheduleIntent }
    | { type: "event"; trigger: EventAutomation["trigger"] };
  credentialMode: "creator" | "system";
  modelId?: string | undefined;
  outcomes: TaskOutcomeInput[] | undefined;
  title: string | undefined;
  titleCost: ThreadModelCost;
  titleModelId: string;
  userId?: string | undefined;
  originalRequest?: string | undefined;
  nowMs: number;
  signal?: AbortSignal | undefined;
}

async function readReplayedAutomation(
  app: Pick<BaseContext, "sql">,
  kind: TaskCandidate["kind"],
  id: string,
): Promise<TaskCandidate | undefined> {
  const db = app.sql.db();
  if (kind === "scheduled") {
    const task = await readScheduledAutomation(db, id);
    if (task?.status === "deleted") {
      throw new ToolInputError(
        "The automation that this request created was deleted. To create another one, send a new request.",
      );
    }
    return task ? { kind, task, ownedByViewer: true } : undefined;
  }
  const task = await getEventAutomation(db, id);
  return task && task.status !== "deleted"
    ? { kind, task, ownedByViewer: true }
    : undefined;
}

async function compileSchedule(
  app: Pick<BaseContext, "config" | "sql">,
  next: NewAutomation,
  schedule: ScheduleIntent,
) {
  const timezone =
    schedule.timezone ??
    (await resolveUserTimezone(app, {
      db: app.sql.db(),
      nowMs: next.nowMs,
      slack: {
        teamId: next.destination.teamId,
        userId: next.creator.createdBy.slackUserId,
      },
      ...(next.userId ? { userId: next.userId } : undefined),
    }));
  try {
    return compileScheduleIntent({
      defaultTimezone: timezone,
      intent: schedule,
      nowMs: next.nowMs,
    });
  } catch (error) {
    if (error instanceof ScheduleIntentError) {
      throw new ToolInputError(error.message);
    }
    throw error;
  }
}

export async function createAutomation(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins"> &
    GatewayProvidersContext &
    SlackWorkspaceContext,
  next: NewAutomation,
): Promise<TaskCandidate> {
  const kind = next.trigger.type === "schedule" ? "scheduled" : "event";
  const { createdBy } = next.creator;
  const { destination } = next;
  const id = automationIdForToolCall({
    kind,
    creatorSlackUserId: createdBy.slackUserId,
    destination,
    toolCallId: next.operationKey,
  });
  const replayed = await readReplayedAutomation(app, kind, id);
  if (replayed) {
    if (
      !sameDestination(replayed.task.destination, destination) ||
      replayed.task.createdBy.slackUserId !== createdBy.slackUserId
    ) {
      throw new ToolInputError(
        "Automation operation identity is invalid. No change to the request can fix this.",
      );
    }
    return replayed;
  }
  const compiled =
    next.trigger.type === "schedule"
      ? await compileSchedule(app, next, next.trigger.schedule)
      : undefined;
  const outcomes: TaskOutcome[] = await resolveTaskOutcomes(
    app,
    next.outcomes,
    destination,
    createdBy.slackUserId,
  );
  const title = await resolveTaskTitle(app, {
    signal: next.signal,
    completeText,
    cost: next.titleCost,
    instruction: automationTaskDescription(next.task),
    modelId: next.titleModelId,
    title: next.title,
  });
  const common = {
    id,
    createdBy,
    creatorIdentityId: next.creator.identity.id,
    credentialMode: next.credentialMode,
    destination,
    ...(next.modelId ? { modelId: next.modelId } : undefined),
    outcomes,
    task: next.task,
    ...(title ? { title } : undefined),
  };
  const db = app.sql.db();
  if (next.trigger.type === "event") {
    const task = await createEventAutomation(
      app,
      db,
      requireSlackChannelMessageScope({
        ...common,
        destinationVisibility:
          next.visibility === "public" ? "public" : "private",
        createdAtMs: next.nowMs,
        trigger: next.trigger.trigger,
      }),
    );
    return { kind: "event", task, ownedByViewer: true };
  }
  const task = await createScheduledAutomation(app, db, {
    ...common,
    createdAtMs: next.nowMs,
    updatedAtMs: next.nowMs,
    conversationAccess: getThreadAccess(destination, next.visibility),
    executionActor: SCHEDULED_AUTOMATION_SYSTEM_ACTOR,
    nextRunAtMs: compiled!.nextRunAtMs,
    originalRequest: next.originalRequest,
    schedule: compiled!.schedule,
    status: "active",
  });
  logInfo(
    "scheduled_automation.create.completed",
    scheduledAutomationAttributes(task),
  );
  return { kind: "scheduled", task, ownedByViewer: true };
}
