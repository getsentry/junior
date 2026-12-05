/**
 * Own the creation of an Automation, for the agent tools and the API.
 * Each surface resolves the Destination, the task, and the trigger its own
 * way, then stores the Automation here.
 */
import type { AppContext } from "@/app/context-types";
import type { Identity, TaskOutcome } from "@sentry/junior-plugin-api";
import type { TaskOutcomeInput } from "@/chat/task-outcomes-schema";
import { completeText, type ConversationModelCost } from "@/chat/core-model";
import { sameDestination } from "@/chat/destination";
import {
  createEventAutomation,
  getEventAutomation,
} from "@/chat/event-automations/store";
import type { EventAutomation } from "@/chat/event-automations/types";
import { resolveUserTimezone } from "@/chat/identities/timezone";
import { logInfo } from "@/chat/logging";
import {
  compileScheduleIntent,
  ScheduleIntentError,
  type ScheduleIntent,
} from "@/chat/scheduled-automations/schedule-intent";
import { sanitizeScheduledAutomationPrincipal } from "@/chat/scheduled-automations/identity";
import {
  createScheduledAutomation,
  readScheduledAutomation,
} from "@/chat/scheduled-automations/tasks";
import { scheduledAutomationAttributes } from "@/chat/scheduled-automations/telemetry";
import { getConversationAccess } from "@/chat/scheduled-automations/tool-support";
import {
  SCHEDULED_AUTOMATION_SYSTEM_ACTOR,
  type ScheduledAutomationPrincipal,
} from "@/chat/scheduled-automations/types";
import { resolveTaskTitle } from "@/chat/services/short-title";
import { requireSlackChannelMessageScope } from "@/chat/slack/channel-message-events";
import { resolveTaskOutcomes } from "@/chat/task-outcomes";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { AutomationDestination } from "./creator";
import type { TaskCandidate } from "./read";
import { automationTaskDescription, type AutomationTask } from "./task";
import { automationIdForToolCall } from "./tool-support";

/** The creator of a new Automation: an account in its Destination workspace. */
export interface AutomationCreator {
  identity: Identity;
  createdBy: ScheduledAutomationPrincipal;
}

/**
 * Return the creator of a new Automation. It is the person's stored Identity
 * in the provider and workspace of the Destination, because the Automation
 * stores its creator as an account there.
 */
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

/** A new Automation that its surface resolved and checked. */
export interface NewAutomation {
  creator: AutomationCreator;
  destination: AutomationDestination;
  /** Visibility of the Destination, not of the requesting Conversation. */
  visibility: "public" | "private" | undefined;
  /**
   * Names one create request. A retry with the same key, creator, and
   * Destination returns the Automation that the first attempt created.
   */
  operationKey: string;
  task: AutomationTask;
  trigger:
    | { type: "schedule"; schedule: ScheduleIntent }
    | { type: "event"; trigger: EventAutomation["trigger"] };
  credentialMode: "creator" | "system";
  outcomes: TaskOutcomeInput[] | undefined;
  title: string | undefined;
  /** Who pays for a generated title. */
  titleCost: ConversationModelCost;
  /** The bot's `fastModelId`. */
  titleModelId: string;
  /** The Junior User whose timezone a schedule without one uses. */
  userId?: string | undefined;
  /** The words of the request, which a scheduled Automation keeps. */
  originalRequest?: string | undefined;
  nowMs: number;
  signal?: AbortSignal | undefined;
}

/** Read the Automation that an earlier attempt of this request created. */
async function readReplayedAutomation(
  app: Pick<AppContext, "sql">,
  kind: TaskCandidate["kind"],
  id: string,
): Promise<TaskCandidate | undefined> {
  const db = app.sql.db();
  if (kind === "scheduled") {
    const task = await readScheduledAutomation(db, id);
    // createScheduledAutomation keeps a deleted row, so it cannot come back.
    if (task?.status === "deleted") {
      throw new ToolInputError(
        "The automation that this request created was deleted. To create another one, send a new request.",
      );
    }
    return task ? { kind, task, ownedByViewer: true } : undefined;
  }
  const task = await getEventAutomation(db, id);
  // A deleted event automation is created again with the same ID.
  return task && task.status !== "deleted"
    ? { kind, task, ownedByViewer: true }
    : undefined;
}

/** Compile a schedule in the timezone that the request or creator uses. */
async function compileSchedule(
  app: Pick<AppContext, "config" | "slackUsers" | "sql">,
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

/**
 * Store a new Automation, or return the one that an earlier attempt of the
 * same request created.
 */
export async function createAutomation(
  app: Pick<
    AppContext,
    | "config"
    | "gatewayProviderCopies"
    | "plugins"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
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
    conversationAccess: getConversationAccess(destination, next.visibility),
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
