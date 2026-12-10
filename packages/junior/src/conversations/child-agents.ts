import type { User } from "@sentry/junior-plugin-api";
import { listChildAgents } from "@/chat/child-agents/list";
import type { AppContext } from "@/app/context-types";
import { throwApiError } from "@/api/http";
import { type ConversationChildAgentsReport } from "@/api/schema/child-agent";
import { readConversationAccessFromSql } from "./access";
import { readConversationAuxiliaryCostsFromSql } from "./auxiliary-costs";
import { readConversationTreeStates } from "./tree-state";
import {
  childAgentTotalsReport,
  readConversationTreeMetricsFromSql,
} from "./usage";

/**
 * Load the direct child agents of one Conversation, or throw a standard API
 * not-found error. Viewers who cannot see private content get only the status,
 * time, and usage of each child agent. Archived children stay in the report,
 * so the dashboard can show and restore them.
 */
export async function requireConversationChildAgents(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  conversationId: string,
  options: { viewer?: User | undefined } = {},
): Promise<ConversationChildAgentsReport> {
  const conversation = await app.stores.conversations.get({ conversationId });
  if (!conversation) throwApiError(404, "Conversation not found.");

  const db = app.sql.db();
  const [accessByConversation, children] = await Promise.all([
    readConversationAccessFromSql(db, [conversationId], options.viewer),
    listChildAgents(app, conversationId),
  ]);
  const canExposePayload =
    accessByConversation.get(conversationId)?.canViewPrivateContent ?? false;
  // Match the child Conversation detail: count the child and its own child
  // agents at any depth.
  const childIds = children.map((agent) => agent.childConversationId);
  const [metricsByChild, auxiliaryCostsByChild, treeByChild] =
    await Promise.all([
      readConversationTreeMetricsFromSql(db, childIds),
      readConversationAuxiliaryCostsFromSql(app, db, childIds),
      readConversationTreeStates(app, db, childIds),
    ]);

  const agents = children.map((agent) => {
    const metrics = metricsByChild.get(agent.childConversationId);
    const auxiliaryCosts = auxiliaryCostsByChild.get(agent.childConversationId);
    const childAgentTotals = childAgentTotalsReport(metrics, auxiliaryCosts);
    const tree = treeByChild.get(agent.childConversationId);
    return {
      conversationId: agent.childConversationId,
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
      ...(canExposePayload
        ? {
            ...(agent.agentName ? { name: agent.agentName } : undefined),
            title: agent.title ?? null,
          }
        : { redacted: true as const }),
    };
  });

  return { agents, conversationId };
}
