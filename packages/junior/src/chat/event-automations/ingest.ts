/**
 * Owns event matching and durable event-automation dispatch.
 *
 * Each matching automation is independently idempotent. Aggregate failures propagate
 * so the provider can retry the original delivery.
 */
import type { AppContext } from "@/app/context-types";
import { automationTaskText } from "@/chat/automations/task";
import { slackMention } from "@/chat/slack/mrkdwn";
import { createHash } from "node:crypto";
import {
  EVENT_SUMMARY_MAX_LENGTH,
  EVENT_TEXT_MAX_LENGTH,
  eventSchema,
  type Event,
  type TaskOutcome,
} from "@sentry/junior-plugin-api";
import {
  dispatchEventAutomation,
  eventAutomationDispatchId,
} from "@/chat/agent-dispatch/context";
import { automationReplyAttribution } from "@/chat/automations/reply-attribution";
import { listOpenAutomationQuestions } from "@/chat/inbox-items/automation-questions";
import { renderTaskInput } from "@/chat/task-input";
import { effectiveTaskOutcomes } from "@/chat/task-outcomes";
import {
  blockEventAutomation,
  findMatchingEventAutomations,
} from "@/chat/event-automations/store";
import { recordEventAutomationRunStarted } from "@/chat/event-automations/runs";
import {
  admitEventAutomationRun,
  eventAutomationRunLimitReason,
} from "@/chat/event-automations/run-limit";
import { notifyAutomationBlocked } from "@/chat/automations/blocked-notice";
import {
  findAutomationSkill,
  missingAutomationSkillReason,
} from "@/chat/automations/skill";
import {
  slackChannelMessageReplyThreadTs,
  slackChannelMessageRunsAutomation,
} from "@/chat/slack/channel-message-events";
import { logWarn } from "@/chat/logging";
import { captureMessage } from "@/chat/sentry";
import type { EventAutomation } from "@/chat/event-automations/types";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import {
  eventAuthorText,
  resolveEventAuthor,
  type AuthorTrust,
} from "@/chat/identities/trust";
import { eventGuidance, type EventCatalog } from "@/chat/events/catalog";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";

/** Bind provider delivery identity to one automation's durable dispatch. */
function eventAutomationDispatchKey(
  taskId: string,
  namespace: string,
  eventKey: string,
): string {
  return `event-automation:${createHash("sha256")
    .update(`${taskId}\0${namespace}\0${eventKey}`)
    .digest("hex")
    .slice(0, 32)}`;
}

/**
 * Render plain agent input for one matching event automation, with the open
 * questions of its earlier runs.
 */
function eventInput(
  task: EventAutomation,
  event: Event,
  outcomes: TaskOutcome[],
  catalog: EventCatalog,
  author: AuthorTrust,
  openQuestions: ReadonlyArray<{ id: string; title: string }>,
): string {
  const guidance = eventGuidance(catalog, event.namespace, event.eventType);
  return renderTaskInput({
    about: task.trigger.label,
    event: event.eventType,
    source: event.namespace,
    creator: slackMention(task.createdBy.slackUserId),
    instructions: automationTaskText(task.task),
    ...(task.task.kind === "skill" ? { skill: task.task.skill } : undefined),
    openQuestions,
    outcomes,
    guidance,
    trustedSummary: event.trustedSummary,
    trustedSummaryMaxLength: EVENT_SUMMARY_MAX_LENGTH,
    verifiedDetails: event.data,
    authorText: eventAuthorText(author),
    externalText: event.untrustedText,
    externalTextMaxLength: EVENT_TEXT_MAX_LENGTH,
  });
}

/**
 * Match a normalized event and dispatch every matching automation.
 *
 * Plugins publish one copy of an occurrence for each scope, such as a pull
 * request and its repository. All copies share one event key. An automation
 * with no identifier matches every copy, and the dispatch key and the run
 * limit both use the event key, so it runs and counts once.
 */
export async function ingestEventAutomations(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "queue"
    | "skillDiscovery"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  input: unknown,
  options: {
    nowMs?: number;
    queue: ConversationWorkQueue;
    teamId: string;
  },
): Promise<{ dispatched: number }> {
  const event = eventSchema.parse(input);
  const db = app.sql.db();
  const nowMs = options.nowMs ?? Date.now();
  const catalog = buildEventCatalog(app);
  const [matches = []] = await findMatchingEventAutomations(
    db,
    [event],
    options.teamId,
    catalog,
  );
  const tasks = matches.filter((task) =>
    slackChannelMessageRunsAutomation(event, task),
  );
  if (tasks.length === 0) return { dispatched: 0 };
  const author = await resolveEventAuthor(app, event);
  let dispatched = 0;
  const errors: unknown[] = [];
  /* oxlint-disable no-await-in-loop -- Each dispatch takes the shared pending-append index lock, which does not wait. */
  for (const task of tasks) {
    try {
      const skill = task.task.kind === "skill" ? task.task.skill : undefined;
      if (skill && !(await findAutomationSkill(app, skill))) {
        const reason = missingAutomationSkillReason(skill);
        if (await blockEventAutomation(app, db, task.id, reason)) {
          await notifyAutomationBlocked(app, {
            automationId: task.id,
            kind: "event",
            reason,
          });
        }
        continue;
      }
      const idempotencyKey = eventAutomationDispatchKey(
        task.id,
        event.namespace,
        event.eventKey,
      );
      const admission = await admitEventAutomationRun(app, {
        automationId: task.id,
        nowMs,
        runKey: idempotencyKey,
      });
      if (admission === "limited") {
        const reason = eventAutomationRunLimitReason(app);
        logWarn("event_automation.run_limit.exceeded", {
          "app.task.id": task.id,
          "app.task.type": "event",
        });
        if (await blockEventAutomation(app, db, task.id, reason)) {
          // One Sentry issue groups every block, so operators see noisy
          // triggers. Capture once per block, not for each refused Event.
          captureMessage("Event automation blocked by run limit", {
            level: "warning",
            fingerprint: ["event_automation.run_limit.blocked"],
            tags: {
              "app.event.namespace": event.namespace,
              "app.task.type": "event",
            },
            extra: {
              "app.event.event_type": event.eventType,
              "app.event_automation.max_runs":
                app.config.bot.maxEventAutomationRuns,
              "app.event_automation.run_window_ms":
                app.config.bot.eventAutomationRunWindowMs,
              "app.event_automation.resource_type":
                task.trigger.resourceType ?? "any",
              "app.task.id": task.id,
            },
          });
          await notifyAutomationBlocked(app, {
            automationId: task.id,
            kind: "event",
            reason,
          });
        }
        continue;
      }
      const replyThreadTs = slackChannelMessageReplyThreadTs(event);
      const destination = replyThreadTs
        ? { ...task.destination, threadTs: replyThreadTs }
        : task.destination;
      const outcomes = effectiveTaskOutcomes(task.outcomes, destination);
      const credentialSubject =
        task.credentialMode === "creator"
          ? {
              type: "user" as const,
              userId: task.createdBy.slackUserId,
              allowedWhen: "event-automation" as const,
              taskId: task.id,
            }
          : undefined;
      // The run's row exists before its dispatch, so the dispatch links it
      // to the run's Conversation before the run's agent can act.
      await recordEventAutomationRunStarted(db, {
        automation: task,
        dispatchId: eventAutomationDispatchId(idempotencyKey),
        nowMs,
      });
      const dispatch = await dispatchEventAutomation(app, {
        automationId: task.id,
        conversationWorkQueue: options.queue,
        nowMs,
        options: {
          idempotencyKey,
          ...(credentialSubject ? { credentialSubject } : undefined),
          destination,
          destinationVisibility: task.destinationVisibility,
          input: eventInput(
            task,
            event,
            outcomes,
            catalog,
            author,
            await listOpenAutomationQuestions(db, task.id),
          ),
          ...(skill ? { skill } : undefined),
          metadata: { eventAutomationId: task.id },
          replyAttribution: automationReplyAttribution(task.title),
          outcomes,
        },
      });
      if (dispatch.status === "created") {
        dispatched += 1;
      }
    } catch (error) {
      errors.push(error);
    }
  }
  /* oxlint-enable no-await-in-loop */
  if (errors.length > 0) {
    throw new AggregateError(
      errors,
      "Failed to dispatch one or more event automations",
    );
  }
  return { dispatched };
}
