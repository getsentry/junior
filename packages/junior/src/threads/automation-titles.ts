import { eq, inArray, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { fallbackShortTitle } from "@/chat/services/short-title";
import {
  automationTaskDescription,
  automationTaskSchema,
} from "@/db/automation-task";
import { juniorAutomationRuns } from "@/db/schema/automation-runs";
import { juniorAutomations } from "@/db/schema/automations";

export async function readAutomationTitlesByThreadId(
  app: Pick<AppContext, "sql">,
  threads: ReadonlyArray<{
    threadId: string;
    title?: string | null | undefined;
  }>,
): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  const untitledIds = threads.flatMap((thread) =>
    thread.title ? [] : [thread.threadId],
  );
  if (untitledIds.length === 0) return titles;
  const rows = await app.sql
    .db()
    .select({
      threadId: juniorAutomationRuns.threadId,
      task: sql<unknown>`${juniorAutomations.record}->'task'`,
      title: juniorAutomations.title,
    })
    .from(juniorAutomationRuns)
    .innerJoin(
      juniorAutomations,
      eq(juniorAutomations.id, juniorAutomationRuns.automationId),
    )
    .where(inArray(juniorAutomationRuns.threadId, untitledIds));
  for (const row of rows) {
    const title =
      row.title?.trim() ||
      fallbackShortTitle(
        automationTaskDescription(automationTaskSchema.parse(row.task)),
        "",
      );
    if (row.threadId && title) titles.set(row.threadId, title);
  }
  return titles;
}
