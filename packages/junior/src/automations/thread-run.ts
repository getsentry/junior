import type { AppContext } from "@/app/context-types";
import { readAutomationExecutionByThreadId } from "@/automations/execution-stats";
import { readThreadRoot } from "@/threads/root";

export interface ThreadAutomationRun {
  automationId: string;
  automationRunId?: string;
  kind: "scheduled" | "event";
}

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
