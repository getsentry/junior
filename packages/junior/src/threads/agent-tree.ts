import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import { mapBounded } from "@/fan-out";
import { readAgentConfig } from "@/threads/sql/agent-config";
import { readChildThreadSender } from "@/threads/sql/child-agents";
import { readAutomationTitlesByThreadId } from "@/threads/automation-titles";
import { readThreadLineage } from "@/threads/lineage";
import type { ThreadKind } from "@/records/thread-values";
import type { ThreadAgentTreeNode } from "./schema/thread";
import type { ThreadAccessReader } from "./access";
import { readFirstHumanMessageTexts } from "./first-message";
import { threadSummaryFromStoredThread } from "./summary";
import { readThreadRecordFromSql } from "./record";

const MAX_AGENT_TREE_DEPTH = 16;

function childLabel(kind: ThreadKind): string {
  return kind === "thread" ? "Thread" : "Task";
}

async function getChildAgentLabel(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  childThreadId: string,
) {
  const [sender, options] = await Promise.all([
    readChildThreadSender(app, childThreadId),
    readAgentConfig(app, childThreadId),
  ]);
  return sender && options
    ? {
        agentName: sender.agentName ?? null,
        agentType: options.agentType ?? null,
        fork: options.fork ?? false,
        title: sender.title ?? null,
      }
    : undefined;
}

export async function readThreadAgentTree(
  app: Pick<BaseContext, "sql"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  thread: { threadId: string; parentThreadId?: string },
  readAccess: ThreadAccessReader,
): Promise<ThreadAgentTreeNode[] | undefined> {
  if (!thread.parentThreadId) {
    return undefined;
  }
  const lineage = (await readThreadLineage(app, thread.threadId)).slice(
    -MAX_AGENT_TREE_DEPTH,
  );
  if (lineage.length < 2) {
    return undefined;
  }
  const ids = lineage.map((entry) => entry.threadId);
  const kindById = new Map(
    lineage.map((entry) => [entry.threadId, entry.kind]),
  );
  const rootRecord = lineage[0]!.parentThreadId
    ? undefined
    : await readThreadRecordFromSql(app.sql.db(), ids[0]!);
  const root = rootRecord?.conversation;

  const [access, automationTitleByThread, firstHumanMessageTextByThread] =
    await Promise.all([
      readAccess(ids),
      readAutomationTitlesByThreadId(app, root ? [root] : []),
      readFirstHumanMessageTexts(app.sql.db(), root ? [root] : []),
    ]);
  return await mapBounded(ids, async (id) => {
    const itemAccess = access.get(id);
    if (rootRecord && root?.threadId === id) {
      const summary = threadSummaryFromStoredThread({
        access: itemAccess,
        automationTitle: automationTitleByThread.get(id),
        conversation: root,
        durationMs: 0,
        firstHumanMessageText: firstHumanMessageTextByThread.get(id),
        status: rootRecord.status,
        turnActive: rootRecord.turnActive,
      });
      return {
        threadId: id,
        kind: root.kind,
        label: summary.displayTitle,
      };
    }
    const kind = kindById.get(id)!;
    if (!itemAccess?.canViewPrivateContent) {
      return { threadId: id, kind, label: childLabel(kind) };
    }
    const agent = await getChildAgentLabel(app, id);
    return {
      threadId: id,
      kind,
      label: agent?.title ?? agent?.agentName ?? childLabel(kind),
      ...(agent?.agentType ? { agentType: agent.agentType } : undefined),
      ...(agent?.fork ? { fork: true as const } : undefined),
    };
  });
}
