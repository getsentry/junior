import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SkillsContext } from "@/chat/skills-context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import { automationTaskText } from "@/db/automation-task";
import { slackMention } from "@/chat/slack-format/mention";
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
} from "@/automations/dispatch";
import { automationReplyAttribution } from "@/automations/reply-attribution";
import { listOpenAutomationQuestions } from "@/automations/open-questions";
import { renderTaskInput } from "@/chat/task-input";
import { effectiveTaskOutcomes } from "@/chat/task-outcomes";
import {
  blockEventAutomation,
  findMatchingEventAutomations,
} from "@/automations/events/store";
import { recordEventAutomationRunStarted } from "@/automations/events/runs";
import {
  admitEventAutomationRun,
  eventAutomationRunLimitReason,
} from "@/automations/events/run-limit";
import { notifyAutomationBlocked } from "@/automations/blocked-notice";
import { findAutomationSkill } from "@/automations/skill";
import { missingAutomationSkillReason } from "@/chat/skills";
import {
  slackChannelMessageReplyThreadTs,
  slackChannelMessageRunsAutomation,
} from "@/chat/events/slack-channel-messages";
import type { AuthorTrust } from "@/chat/author-trust";
import { logWarn } from "@/chat/logging";
import { captureMessage } from "@/chat/sentry";
import type { EventAutomation } from "@/db/event-automation";
import { eventAuthorText, resolveEventAuthor } from "@/chat/identities/trust";
import { eventGuidance, type EventCatalog } from "@/chat/events/catalog";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";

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

function eventInput(
  task: EventAutomation,
  event: Event,
  outcomes: TaskOutcome[],
  catalog: EventCatalog,
  author: AuthorTrust,
  fromOutside: boolean,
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
    fromOutside,
  });
}

export async function ingestEventAutomations(
  app: Pick<BaseContext, "config" | "paths" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "catalog" | "plugins"> &
    SkillsContext &
    SlackWorkspaceContext &
    CoreHooksContext,
  input: unknown,
  options: {
    admit?: () => Promise<boolean>;
    author: AuthorTrust;
    nowMs?: number;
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
  if (options.admit && !(await options.admit())) return { dispatched: 0 };
  const { author } = options;
  const openedBy = await resolveEventAuthor(app, event, event.openedBy);
  const fromOutside =
    author.status === "untrusted" || openedBy.status === "untrusted";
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
        task.credentialMode === "creator" && !fromOutside
          ? {
              type: "user" as const,
              userId: task.createdBy.slackUserId,
              allowedWhen: "event-automation" as const,
              taskId: task.id,
            }
          : undefined;
      await recordEventAutomationRunStarted(db, {
        automation: task,
        dispatchId: eventAutomationDispatchId(idempotencyKey),
        fromOutside,
        nowMs,
      });
      const dispatch = await dispatchEventAutomation(app, {
        automationId: task.id,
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
            fromOutside,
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
