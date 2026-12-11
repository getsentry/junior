import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/fan-out";
import { getChildAgentLabel } from "@/chat/child-agents/store";
import { readAutomationTitlesByThreadId } from "@/automations/execution-stats";
import { readThreadLineage } from "@/threads/lineage";
import type { ThreadKind } from "@/threads/store";
import type { ThreadAgentTreeNode } from "./schema/thread";
import type { ThreadAccessReader } from "./access";
import { readFirstHumanMessageTexts } from "./first-message";
import { threadSummaryFromStoredThread } from "./summary";
import { readThreadRecordFromSql } from "./record";

/** Bound the parent chain that one agent tree reads. */
const MAX_AGENT_TREE_DEPTH = 16;

/** Name a child the viewer cannot read, or one with no agent label. */
function childLabel(kind: ThreadKind): string {
  return kind === "thread" ? "Thread" : "Task";
}

/**
 * Read the agent tree of a child Conversation: its parent chain, root first,
 * with the child last. Returns undefined for a root Conversation. Each
 * Conversation has its own access check, so a viewer sees a label only where
 * they can see private content.
 */
export async function readThreadAgentTree(
  app: Pick<AppContext, "plugins" | "sql" | "stores">,
  conversation: { conversationId: string; parentConversationId?: string },
  readAccess: ThreadAccessReader,
): Promise<ThreadAgentTreeNode[] | undefined> {
  // Every full detail read calls this, and a root Conversation must not need
  // any read.
  if (!conversation.parentConversationId) {
    return undefined;
  }
  const lineage = (
    await readThreadLineage(app, conversation.conversationId)
  ).slice(-MAX_AGENT_TREE_DEPTH);
  if (lineage.length < 2) {
    return undefined;
  }
  const ids = lineage.map((entry) => entry.conversationId);
  const kindById = new Map(
    lineage.map((entry) => [entry.conversationId, entry.kind]),
  );
  // After a cycle or the depth bound, the first entry is still a child.
  const rootRecord = lineage[0]!.parentConversationId
    ? undefined
    : await readThreadRecordFromSql(app.sql.db(), ids[0]!);
  const root = rootRecord?.conversation;

  const [
    access,
    automationTitleByConversation,
    firstHumanMessageTextByConversation,
  ] = await Promise.all([
    readAccess(ids),
    readAutomationTitlesByThreadId(app, root ? [root] : []),
    readFirstHumanMessageTexts(app.sql.db(), root ? [root] : []),
  ]);
  return await mapBounded(ids, async (id) => {
    const itemAccess = access.get(id);
    if (rootRecord && root?.conversationId === id) {
      // The summary projection owns root titles and their privacy labels.
      const summary = threadSummaryFromStoredThread({
        access: itemAccess,
        automationTitle: automationTitleByConversation.get(id),
        conversation: root,
        durationMs: 0,
        firstHumanMessageText: firstHumanMessageTextByConversation.get(id),
        status: rootRecord.status,
      });
      return {
        conversationId: id,
        kind: root.kind,
        label: summary.displayTitle,
      };
    }
    const kind = kindById.get(id)!;
    if (!itemAccess?.canViewPrivateContent) {
      return { conversationId: id, kind, label: childLabel(kind) };
    }
    const agent = await getChildAgentLabel(app, id);
    return {
      conversationId: id,
      kind,
      label: agent?.title ?? agent?.agentName ?? childLabel(kind),
      ...(agent?.agentType ? { agentType: agent.agentType } : undefined),
      ...(agent?.fork ? { fork: true as const } : undefined),
    };
  });
}
