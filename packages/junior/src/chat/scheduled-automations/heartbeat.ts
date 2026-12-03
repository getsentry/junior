import type { AppContext } from "@/app/context-types";
import { slackMention } from "@/chat/slack/mrkdwn";
import { type Dispatch } from "@sentry/junior-plugin-api";
import {
  dispatchScheduledAutomation,
  getScheduledAutomationDispatch,
} from "@/chat/agent-dispatch/context";
import { isTerminalDispatchStatus } from "@/chat/agent-dispatch/store";
import { AGENT_DISPATCH_MAX_AGE_MS } from "@/chat/agent-dispatch/work";
import { listOpenAutomationQuestions } from "@/chat/inbox-items/automation-questions";
import { renderTaskInput } from "@/chat/task-input";
import { automationTaskText } from "@/chat/automations/task";
import {
  findAutomationSkill,
  missingAutomationSkillReason,
} from "@/chat/automations/skill";
import { effectiveTaskOutcomes } from "@/chat/task-outcomes";
import { logInfo } from "@/chat/logging";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { notifyAutomationBlocked } from "@/chat/automations/blocked-notice";
import { settleEventAutomationRuns } from "@/chat/event-automations/runs";
import { automationReplyAttribution } from "@/chat/automations/reply-attribution";
import type { JuniorDatabase } from "@/db/db";
import {
  advanceScheduledAutomationAfterRun,
  claimDueScheduledRun,
  listIncompleteScheduledRuns,
  markScheduledRunBlocked,
  markScheduledRunCompleted,
  markScheduledRunDispatched,
  markScheduledRunFailed,
  markScheduledRunSkipped,
} from "./runs";
import { readScheduledAutomation } from "./tasks";
import {
  logScheduledAutomationRunSkipped,
  scheduledAutomationRunAttributes,
} from "./telemetry";
import type { ScheduledRun, ScheduledAutomation } from "./types";

const SCHEDULED_AUTOMATION_HEARTBEAT_LIMIT = 10;

function singleLineMetadataValue(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Render the due scheduled automation as plain agent input, with the open
 * questions of its earlier runs.
 */
async function buildDispatchInput(
  db: JuniorDatabase,
  task: ScheduledAutomation,
): Promise<string> {
  return renderTaskInput({
    creator: slackMention(task.createdBy.slackUserId),
    instructions: automationTaskText(task.task),
    ...(task.task.kind === "skill" ? { skill: task.task.skill } : undefined),
    openQuestions: await listOpenAutomationQuestions(db, task.id),
    outcomes: effectiveTaskOutcomes(task.outcomes, task.destination),
  });
}

function buildDispatchMetadata(args: {
  nowMs: number;
  run: ScheduledRun;
  task: ScheduledAutomation;
}): Record<string, string> {
  return {
    runId: args.run.id,
    schedule: singleLineMetadataValue(args.task.schedule.description),
    scheduleKind: args.task.schedule.kind,
    scheduledFor: new Date(args.run.scheduledForMs).toISOString(),
    runningAt: new Date(args.nowMs).toISOString(),
    taskId: args.task.id,
    timezone: args.task.schedule.timezone,
    ...(args.task.schedule.recurrence
      ? {
          recurrenceFrequency: args.task.schedule.recurrence.frequency,
          recurrenceInterval: String(args.task.schedule.recurrence.interval),
          recurrenceStartDate: args.task.schedule.recurrence.startDate,
        }
      : undefined),
  };
}

function shouldSkipRun(
  task: ScheduledAutomation,
  run: ScheduledRun,
): string | undefined {
  if (task.status === "deleted") {
    return `Scheduled automation ${task.id} was deleted before the run started.`;
  }
  if (task.status !== "active") {
    return `Scheduled automation ${task.id} was ${task.status} before the run started.`;
  }
  if (
    task.nextRunAtMs !== run.scheduledForMs &&
    task.runNowAtMs !== run.scheduledForMs
  ) {
    return `Scheduled automation ${task.id} no longer targets ${new Date(run.scheduledForMs).toISOString()}.`;
  }
  return undefined;
}

async function logRunOutcome(args: {
  eventName:
    | "scheduled_automation.run.completed"
    | "scheduled_automation.run.failed"
    | "scheduled_automation.run.blocked";
  run: ScheduledRun;
  db: JuniorDatabase;
  /** Prefer a fresh task load after terminal status transitions. */
  task?: ScheduledAutomation;
  extras?: Record<string, unknown> | undefined;
}): Promise<void> {
  const task =
    args.task ?? (await readScheduledAutomation(args.db, args.run.taskId));
  if (!task) {
    logInfo(args.eventName, {
      "app.task.id": args.run.taskId,
      "app.task.type": "scheduled",
      "app.task.run.id": args.run.id,
      "app.task.run.status": args.run.status,
      "app.task.run.scheduled_for": new Date(
        args.run.scheduledForMs,
      ).toISOString(),
      ...(args.run.dispatchId
        ? { "app.dispatch.id": args.run.dispatchId }
        : undefined),
      ...(args.run.resultMessageTs
        ? { "app.task.result_message_ts": args.run.resultMessageTs }
        : undefined),
      ...args.extras,
    });
    return;
  }
  logInfo(
    args.eventName,
    scheduledAutomationRunAttributes(task, args.run, args.extras),
  );
}

async function applyDispatchResult(
  app: Pick<AppContext, "config" | "plugins" | "sql">,
  args: {
    dispatch: Dispatch;
    db: JuniorDatabase;
    nowMs: number;
    run: ScheduledRun;
  },
): Promise<boolean> {
  if (args.dispatch.status === "completed") {
    const completed = await markScheduledRunCompleted(app, args.db, {
      completedAtMs: args.nowMs,
      resultMessageTs: args.dispatch.resultMessageTs,
      runId: args.run.id,
      startedAtMs: args.run.startedAtMs!,
    });
    if (!completed) return false;
    await advanceScheduledAutomationAfterRun(app, args.db, {
      nowMs: args.nowMs,
      run: args.run,
      status: "completed",
    });
    await logRunOutcome({
      eventName: "scheduled_automation.run.completed",
      run: completed,
      db: args.db,
    });
    return true;
  }
  if (args.dispatch.status === "blocked") {
    const blocked = await markScheduledRunBlocked(app, args.db, {
      completedAtMs: args.nowMs,
      errorMessage: args.dispatch.errorMessage ?? "Dispatch blocked.",
      runId: args.run.id,
      startedAtMs: args.run.startedAtMs!,
    });
    if (!blocked) return false;
    const storedBlock = await advanceScheduledAutomationAfterRun(app, args.db, {
      errorMessage: blocked.errorMessage,
      nowMs: args.nowMs,
      run: args.run,
      status: "blocked",
    });
    // Notify only when the block is stored, so the dashboard matches.
    if (storedBlock) {
      await notifyAutomationBlocked(app, {
        automationId: args.run.taskId,
        dispatchId: args.dispatch.id,
        kind: "scheduled",
        reason: blocked.errorMessage ?? "Dispatch blocked.",
      });
    }
    await logRunOutcome({
      eventName: "scheduled_automation.run.blocked",
      run: blocked,
      db: args.db,
      extras: blocked.errorMessage
        ? { "app.task.run.error": blocked.errorMessage }
        : undefined,
    });
    return true;
  }
  if (args.dispatch.status === "failed") {
    const failed = await markScheduledRunFailed(app, args.db, {
      completedAtMs: args.nowMs,
      errorMessage: args.dispatch.errorMessage ?? "Dispatch failed.",
      runId: args.run.id,
      startedAtMs: args.run.startedAtMs,
    });
    if (!failed) return false;
    await advanceScheduledAutomationAfterRun(app, args.db, {
      errorMessage: failed.errorMessage,
      nowMs: args.nowMs,
      run: args.run,
      status: "failed",
    });
    await logRunOutcome({
      eventName: "scheduled_automation.run.failed",
      run: failed,
      db: args.db,
      extras: failed.errorMessage
        ? { "app.task.run.error": failed.errorMessage }
        : undefined,
    });
    return true;
  }
  return false;
}

async function finishClaimedRun(
  app: Pick<AppContext, "config" | "plugins" | "sql">,
  args: {
    db: JuniorDatabase;
    errorMessage: string;
    nowMs: number;
    run: ScheduledRun;
    status: "blocked" | "failed";
  },
): Promise<void> {
  const finished =
    args.status === "blocked"
      ? await markScheduledRunBlocked(app, args.db, {
          completedAtMs: args.nowMs,
          errorMessage: args.errorMessage,
          runId: args.run.id,
        })
      : await markScheduledRunFailed(app, args.db, {
          completedAtMs: args.nowMs,
          errorMessage: args.errorMessage,
          runId: args.run.id,
          startedAtMs: args.run.startedAtMs,
        });
  if (!finished) return;
  const storedBlock = await advanceScheduledAutomationAfterRun(app, args.db, {
    errorMessage: args.errorMessage,
    nowMs: args.nowMs,
    run: args.run,
    status: args.status,
  });
  if (storedBlock) {
    await notifyAutomationBlocked(app, {
      automationId: args.run.taskId,
      kind: "scheduled",
      reason: args.errorMessage,
    });
  }
  await logRunOutcome({
    eventName:
      args.status === "blocked"
        ? "scheduled_automation.run.blocked"
        : "scheduled_automation.run.failed",
    run: finished,
    db: args.db,
    extras: { "app.task.run.error": args.errorMessage },
  });
}

/**
 * Settle finished runs of both Automation kinds, then enqueue a bounded batch
 * of due Scheduled automations.
 */
export async function runScheduledAutomationHeartbeat(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "queue"
    | "skillDiscovery"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    conversationWorkQueue: ConversationWorkQueue;
    nowMs: number;
  },
): Promise<number> {
  const db = app.sql.db();
  await settleEventAutomationRuns(app, db, args.nowMs);
  let processedCount = 0;
  let dispatchCount = 0;
  /* oxlint-disable no-await-in-loop -- Settle runs in schedule order, so each Automation's runs finish in order. */
  for (const run of await listIncompleteScheduledRuns(db)) {
    if (!run.dispatchId) continue;
    const dispatch = await getScheduledAutomationDispatch(app, run.dispatchId);
    if (!dispatch) {
      await finishClaimedRun(app, {
        db,
        errorMessage: "Scheduled automation dispatch record is missing.",
        nowMs: args.nowMs,
        run,
        status: "failed",
      });
      continue;
    }
    if (
      await applyDispatchResult(app, {
        db,
        dispatch,
        nowMs: args.nowMs,
        run,
      })
    ) {
      processedCount += 1;
      continue;
    }
    // Dispatch work does not run past this age. A dispatch that is still
    // open now lost its work, and its run would block every later run.
    if (
      !isTerminalDispatchStatus(dispatch.status) &&
      args.nowMs - (run.startedAtMs ?? run.claimedAtMs) >
        AGENT_DISPATCH_MAX_AGE_MS
    ) {
      await finishClaimedRun(app, {
        db,
        errorMessage:
          "Scheduled automation run did not finish within 24 hours.",
        nowMs: args.nowMs,
        run,
        status: "failed",
      });
    }
  }
  /* oxlint-enable no-await-in-loop */

  /* oxlint-disable no-await-in-loop -- Claim one due run at a time, up to the heartbeat limit. */
  for (
    let index = processedCount;
    index < SCHEDULED_AUTOMATION_HEARTBEAT_LIMIT;
    index += 1
  ) {
    const run = await claimDueScheduledRun(app, db, { nowMs: args.nowMs });
    if (!run) break;
    const task = await readScheduledAutomation(db, run.taskId);
    if (!task) {
      const failed = await markScheduledRunFailed(app, db, {
        completedAtMs: args.nowMs,
        errorMessage: `Scheduled automation ${run.taskId} was not found`,
        runId: run.id,
      });
      if (failed) {
        await logRunOutcome({
          eventName: "scheduled_automation.run.failed",
          run: failed,
          db,
          extras: {
            "app.task.run.error": `Scheduled automation ${run.taskId} was not found`,
          },
        });
      }
      continue;
    }
    logInfo(
      "scheduled_automation.run.claimed",
      scheduledAutomationRunAttributes(task, run),
    );
    const skippedReason = shouldSkipRun(task, run);
    if (skippedReason) {
      const skipped = await markScheduledRunSkipped(app, db, {
        completedAtMs: args.nowMs,
        errorMessage: skippedReason,
        runId: run.id,
      });
      if (skipped) {
        logScheduledAutomationRunSkipped(task, skipped, {
          "app.task.run.error": skippedReason,
        });
      }
      continue;
    }

    const skill = task.task.kind === "skill" ? task.task.skill : undefined;
    if (skill && !(await findAutomationSkill(app, skill))) {
      await finishClaimedRun(app, {
        db,
        errorMessage: missingAutomationSkillReason(skill),
        nowMs: args.nowMs,
        run,
        status: "blocked",
      });
      continue;
    }

    let dispatch;
    try {
      dispatch = await dispatchScheduledAutomation(app, {
        automationId: task.id,
        conversationWorkQueue: args.conversationWorkQueue,
        nowMs: args.nowMs,
        options: {
          idempotencyKey: run.id,
          ...(task.credentialMode === "creator"
            ? {
                credentialSubject: {
                  type: "user" as const,
                  userId: task.createdBy.slackUserId,
                  allowedWhen: "scheduled-automation" as const,
                  taskId: task.id,
                },
              }
            : undefined),
          destination: task.destination,
          destinationVisibility: task.conversationAccess.visibility,
          input: await buildDispatchInput(db, task),
          ...(skill ? { skill } : undefined),
          metadata: buildDispatchMetadata({ nowMs: args.nowMs, run, task }),
          replyAttribution: automationReplyAttribution(task.title),
          outcomes: effectiveTaskOutcomes(task.outcomes, task.destination),
        },
      });
    } catch (error) {
      await finishClaimedRun(app, {
        db,
        errorMessage:
          error instanceof Error
            ? `Scheduled automation dispatch could not be created: ${error.message}`
            : "Scheduled automation dispatch could not be created.",
        nowMs: args.nowMs,
        run,
        status: "blocked",
      });
      continue;
    }
    const dispatched = await markScheduledRunDispatched(app, db, {
      claimedAtMs: run.claimedAtMs,
      dispatchId: dispatch.id,
      nowMs: args.nowMs,
      runId: run.id,
      task,
    });
    logInfo(
      "scheduled_automation.run.dispatched",
      scheduledAutomationRunAttributes(
        task,
        dispatched ?? { ...run, dispatchId: dispatch.id },
        {
          "app.dispatch.id": dispatch.id,
        },
      ),
    );
    dispatchCount += 1;
  }
  /* oxlint-enable no-await-in-loop */
  return dispatchCount;
}
