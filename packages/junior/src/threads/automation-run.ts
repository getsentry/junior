import { and, eq, sql } from "drizzle-orm";
import type { BaseContext } from "@/base-context";
import { juniorAutomationRuns } from "@/db/schema/automation-runs";
import { juniorAutomationVersions } from "@/db/schema/automation-versions";
import { juniorAutomations } from "@/db/schema/automations";
import { juniorThreads } from "@/db/schema/threads";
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

export async function readAutomationModelId(
  app: { sql: Pick<BaseContext["sql"], "db"> },
  threadId: string,
): Promise<string | undefined> {
  const [run] = await app.sql
    .db()
    .select({
      modelId: sql<
        string | null
      >`${juniorAutomationVersions.definition}->>'modelId'`,
    })
    .from(juniorThreads)
    .innerJoin(
      juniorAutomationRuns,
      eq(
        juniorAutomationRuns.threadId,
        sql`coalesce(${juniorThreads.rootThreadId}, ${juniorThreads.threadId})`,
      ),
    )
    .innerJoin(
      juniorAutomationVersions,
      and(
        eq(
          juniorAutomationVersions.automationId,
          juniorAutomationRuns.automationId,
        ),
        eq(
          juniorAutomationVersions.version,
          juniorAutomationRuns.automationVersion,
        ),
      ),
    )
    .where(eq(juniorThreads.threadId, threadId))
    .limit(1);
  return run?.modelId ?? undefined;
}
