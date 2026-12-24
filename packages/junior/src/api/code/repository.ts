import type { AppContext } from "@/app/context-types";
import type { JuniorDatabase } from "@/db/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { codeRepositoryUrl } from "@/chat/plugins/code-links";
import { listWorkspacesByRepository } from "@/chat/sandbox/workspaces/store";
import { juniorCodeChanges, juniorCodeRepositories } from "@/db/schema";
import type { CodeChangeState } from "@sentry/junior-plugin-api";
import { type CodeRepositoryReport } from "@/chat/code/schema";
import {
  codeChangeReport,
  codeChangeReportColumns,
  readCodeWindows,
} from "@/chat/code/overview";

const REPOSITORY_CHANGE_LIMIT = 100;

function countState(state: CodeChangeState) {
  return sql<number>`count(*) filter (where ${juniorCodeChanges.state} = ${state})`.mapWith(
    Number,
  );
}

export async function readCodeRepository(
  app: Pick<AppContext, "plugins">,
  db: JuniorDatabase,
  repositoryId: string,
  options: { nowMs?: number; state?: CodeChangeState } = {},
): Promise<CodeRepositoryReport | undefined> {
  const nowMs = options.nowMs ?? Date.now();
  const [row] = await db
    .select({
      closed: countState("closed"),
      id: juniorCodeRepositories.id,
      merged: countState("merged"),
      name: juniorCodeRepositories.name,
      open: countState("open"),
      provider: juniorCodeRepositories.provider,
    })
    .from(juniorCodeRepositories)
    .leftJoin(
      juniorCodeChanges,
      eq(juniorCodeChanges.repositoryId, juniorCodeRepositories.id),
    )
    .where(eq(juniorCodeRepositories.id, repositoryId))
    .groupBy(juniorCodeRepositories.id);
  if (!row) return undefined;
  const { closed, merged, open, ...repository } = row;
  const [windows, changes, workspaces] = await Promise.all([
    readCodeWindows(db, { nowMs, repositoryId }),
    db
      .select(codeChangeReportColumns)
      .from(juniorCodeChanges)
      .innerJoin(
        juniorCodeRepositories,
        eq(juniorCodeChanges.repositoryId, juniorCodeRepositories.id),
      )
      .where(
        and(
          eq(juniorCodeChanges.repositoryId, repositoryId),
          options.state
            ? eq(juniorCodeChanges.state, options.state)
            : undefined,
        ),
      )
      .orderBy(desc(juniorCodeChanges.updatedAt))
      .limit(REPOSITORY_CHANGE_LIMIT),
    listWorkspacesByRepository(db, {
      provider: repository.provider,
      repo: repository.name,
    }),
  ]);
  return {
    activityDays: windows.activityDays,
    activityHours: windows.activityHours,
    activitySixHours: windows.activitySixHours,
    changeCounts: { closed, merged, open },
    changes: changes.map((change) => codeChangeReport(app, change)),
    generatedAt: windows.windowEnd.toISOString(),
    repository: {
      ...repository,
      url: codeRepositoryUrl(app, repository),
    },
    summary: windows.summary,
    windowEnd: windows.windowEnd.toISOString(),
    windowStart: windows.windowStart.toISOString(),
    workspaces,
  };
}
