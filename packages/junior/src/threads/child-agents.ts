import type { User } from "@sentry/junior-plugin-api";
import { listChildAgents } from "@/chat/child-agents/list";
import type { AppContext } from "@/app/context-types";
import { throwApiError } from "@/api/http";
import { type ThreadChildAgentsReport } from "@/api/schema/child-agent";
import { readThreadAccessFromSql } from "./access";
import { readThreadAuxiliaryCostsFromSql } from "./auxiliary-costs";
import { readThreadTreeStates } from "./tree-state";
import { childAgentTotalsReport, readThreadTreeMetricsFromSql } from "./usage";

/**
 * Load the direct child agents of one Conversation, or throw a standard API
 * not-found error. Viewers who cannot see private content get only the status,
 * time, and usage of each child agent. Archived children stay in the report,
 * so the dashboard can show and restore them.
 */
export async function requireThreadChildAgents(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  conversationId: string,
  options: { viewer?: User | undefined } = {},
): Promise<ThreadChildAgentsReport> {
  const conversation = await app.stores.conversations.get({ conversationId });
  if (!conversation) throwApiError(404, "Conversation not found.");

  const db = app.sql.db();
  const [accessByConversation, children] = await Promise.all([
    readThreadAccessFromSql(db, [conversationId], options.viewer),
    listChildAgents(app, conversationId),
  ]);
  const canExposePayload =
    accessByConversation.get(conversationId)?.canViewPrivateContent ?? false;
  // Match the child Conversation detail: count the child and its own child
  // agents at any depth.
  const childIds = children.map((agent) => agent.childConversationId);
  const [metricsByChild, auxiliaryCostsByChild, treeByChild] =
    await Promise.all([
      readThreadTreeMetricsFromSql(db, childIds),
      readThreadAuxiliaryCostsFromSql(app, db, childIds),
      readThreadTreeStates(app, db, childIds),
    ]);

  const agents = children.map((agent) => {
    const metrics = metricsByChild.get(agent.childConversationId);
    const auxiliaryCosts = auxiliaryCostsByChild.get(agent.childConversationId);
    const childAgentTotals = childAgentTotalsReport(metrics, auxiliaryCosts);
    const tree = treeByChild.get(agent.childConversationId);
    return {
      threadId: agent.childConversationId,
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

  return { agents, threadId: conversationId };
}
