import { eq } from "drizzle-orm";
import type { BaseContext } from "@/base-context";
import { juniorAutomationRuns } from "@/db/schema/automation-runs";
import { juniorAutomations } from "@/db/schema/automations";
import { readThreadRoot } from "@/threads/root";

export interface ThreadAutomationRun {
  automationId: string;
  automationRunId: string;
  fromOutside: boolean;
  kind: "scheduled" | "event";
}

export async function readThreadAutomationRun(
  app: Pick<BaseContext, "sql">,
  threadId: string,
): Promise<ThreadAutomationRun | undefined> {
  const [run] = await app.sql
    .db()
    .select({
      automationId: juniorAutomationRuns.automationId,
      automationRunId: juniorAutomationRuns.id,
      fromOutside: juniorAutomationRuns.fromOutside,
      kind: juniorAutomations.kind,
    })
    .from(juniorAutomationRuns)
    .innerJoin(
      juniorAutomations,
      eq(juniorAutomations.id, juniorAutomationRuns.automationId),
    )
    .where(eq(juniorAutomationRuns.threadId, threadId))
    .limit(1);
  return run;
}

export async function readRootAutomationRun(
  app: Pick<BaseContext, "sql">,
  threadId: string,
): Promise<ThreadAutomationRun | undefined> {
  const root = await readThreadRoot(app, threadId);
  return await readThreadAutomationRun(app, root?.threadId ?? threadId);
}
