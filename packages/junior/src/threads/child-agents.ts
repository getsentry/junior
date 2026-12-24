import type { User } from "@sentry/junior-plugin-api";
import { listChildAgents } from "@/threads/sql/child-agents";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import { throwApiError } from "@/operations/http";
import { type ThreadChildAgentsReport } from "@/threads/schema/child-agents";
import { readThreadAccessFromSql } from "./access";
import { readThreadAuxiliaryCostsFromSql } from "./auxiliary-costs";
import { readThreadTreeStates } from "./tree-state";
import { childAgentTotalsReport, readThreadTreeMetricsFromSql } from "./usage";

export async function requireThreadChildAgents(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  threadId: string,
  options: { viewer?: User | undefined } = {},
): Promise<ThreadChildAgentsReport> {
  const thread = await app.stores.threads.get({
    threadId,
  });
  if (!thread) throwApiError(404, "Thread not found.");

  const db = app.sql.db();
  const [accessByThread, children] = await Promise.all([
    readThreadAccessFromSql(db, [threadId], options.viewer),
    listChildAgents(app, threadId),
  ]);
  const canExposePayload =
    accessByThread.get(threadId)?.canViewPrivateContent ?? false;
  const childIds = children.map((agent) => agent.childThreadId);
  const [metricsByChild, auxiliaryCostsByChild, treeByChild] =
    await Promise.all([
      readThreadTreeMetricsFromSql(db, childIds),
      readThreadAuxiliaryCostsFromSql(app, db, childIds),
      readThreadTreeStates(app, db, childIds),
    ]);

  const agents = children.map((agent) => {
    const metrics = metricsByChild.get(agent.childThreadId);
    const auxiliaryCosts = auxiliaryCostsByChild.get(agent.childThreadId);
    const childAgentTotals = childAgentTotalsReport(metrics, auxiliaryCosts);
    const tree = treeByChild.get(agent.childThreadId);
    return {
      threadId: agent.childThreadId,
      cumulativeDurationMs: metrics?.durationMs ?? 0,
      ...(metrics?.usage ? { cumulativeUsage: metrics.usage } : undefined),
      ...(auxiliaryCosts
        ? { auxiliaryCosts: auxiliaryCosts.total }
        : undefined),
      ...(childAgentTotals ? { childAgentTotals } : undefined),
      archivedAt:
        agent.archivedAtMs !== undefined
          ? new Date(agent.archivedAtMs).toISOString()
          : null,
      kind: agent.kind,
      ...(agent.lastResult ? { lastResult: agent.lastResult } : undefined),
      status: agent.status,
      treeState: tree?.treeState ?? "done",
      updatedAt: new Date(agent.updatedAtMs).toISOString(),
      watching: tree?.watching ?? false,
      ...(agent.workingSinceMs !== undefined
        ? { workingSince: new Date(agent.workingSinceMs).toISOString() }
        : undefined),
      ...(canExposePayload
        ? {
            ...(agent.agentName ? { name: agent.agentName } : undefined),
            title: agent.title ?? null,
          }
        : { redacted: true as const }),
    };
  });

  return { agents, threadId };
}
