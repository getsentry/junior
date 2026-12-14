import type { AppContext } from "@/app/context-types";
import { readAutomationExecutionByThreadId } from "@/automations/execution-stats";
import { readThreadRoot } from "@/threads/root";

/** The Automation of one run, read from the run's stored record. */
export interface ThreadAutomationRun {
  automationId: string;
  automationRunId?: string;
  kind: "scheduled" | "event";
}

/**
 * Return the Automation run of one Automation Conversation. Each run's row
 * links its Conversation before the run's agent acts, and the row lasts as
 * long as the Automation.
 */
export async function readThreadAutomationRun(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<ThreadAutomationRun | undefined> {
  const run = await readAutomationExecutionByThreadId(app, {
    conversationId,
  });
  return run
    ? {
        automationId: run.automationId,
        automationRunId: run.runId,
        kind: run.kind,
      }
    : undefined;
}

/**
 * Return the Automation run that a Conversation tree belongs to: the run of
 * its root. A child agent at any depth does its root run's work.
 */
export async function readRootAutomationRun(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<ThreadAutomationRun | undefined> {
  const root = await readThreadRoot(app, conversationId);
  return await readThreadAutomationRun(
    app,
    root?.conversationId ?? conversationId,
  );
}
