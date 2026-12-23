import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import { and, eq } from "drizzle-orm";
import {
  getDispatchThreadId,
  getDispatchRecord,
} from "@/chat/agent-dispatch/store";
import {
  existingThreadId,
  recordAutomationExecution,
} from "@/automations/execution-stats";
import { threadCostOf } from "@/automations/run-cost";
import { automationVersionOf } from "@/automations/versions";
import type { EventAutomation } from "@/db/event-automation";
import type { JuniorDatabase } from "@/db/db";
import { juniorAutomationRuns } from "@/db/schema/automation-runs";
import { juniorAutomations } from "@/db/schema/automations";
import { mapBounded } from "@/fan-out";

export async function recordEventAutomationRunStarted(
  db: JuniorDatabase,
  args: {
    automation: EventAutomation;
    dispatchId: string;
    fromOutside: boolean;
    nowMs: number;
  },
): Promise<void> {
  const threadId = getDispatchThreadId({ id: args.dispatchId });
  await db
    .insert(juniorAutomationRuns)
    .values({
      id: args.dispatchId,
      automationId: args.automation.id,
      automationVersion: automationVersionOf(args.automation),
      threadId: existingThreadId(threadId),
      costMicroUsd: threadCostOf(threadId),
      startedAtMs: args.nowMs,
      fromOutside: args.fromOutside,
      status: "running",
    })
    .onConflictDoNothing({ target: juniorAutomationRuns.id });
}

const MISSING_DISPATCH_GRACE_MS = 5 * 60_000;

export async function settleEventAutomationRuns(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins"> &
    CoreHooksContext,
  db: JuniorDatabase,
  nowMs: number,
): Promise<void> {
  const runs = await db
    .select({
      automationId: juniorAutomationRuns.automationId,
      id: juniorAutomationRuns.id,
      startedAtMs: juniorAutomationRuns.startedAtMs,
    })
    .from(juniorAutomationRuns)
    .innerJoin(
      juniorAutomations,
      eq(juniorAutomations.id, juniorAutomationRuns.automationId),
    )
    .where(
      and(
        eq(juniorAutomations.kind, "event"),
        eq(juniorAutomationRuns.status, "running"),
      ),
    );
  const dispatches = await mapBounded(runs, (run) =>
    getDispatchRecord(app, run.id),
  );
  for (const [index, run] of runs.entries()) {
    const dispatch = dispatches[index];
    if (
      !dispatch &&
      (run.startedAtMs ?? 0) > nowMs - MISSING_DISPATCH_GRACE_MS
    ) {
      continue;
    }
    const status = dispatch?.status ?? "failed";
    if (status !== "blocked" && status !== "completed" && status !== "failed") {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- Record runs in order, so an Automation's latest run is recorded last.
    await recordAutomationExecution(app, run.automationId, {
      threadId: getDispatchThreadId({ id: run.id }),
      errorMessage: dispatch
        ? dispatch.errorMessage
        : "Event automation dispatch record is missing.",
      executionId: run.id,
      nowMs: dispatch?.updatedAtMs ?? nowMs,
      status,
    });
  }
}
