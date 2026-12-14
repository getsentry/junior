import type { AppContext } from "@/app/context-types";
import {
  type ThreadTreeNode,
  readThreadTrees,
} from "@/threads/sql/thread-tree";
import { createPluginCodeChanges } from "@/chat/code/plugin-code-changes";
import { createPluginCache } from "@/chat/plugins/cache";
import { createPluginLogger } from "@/chat/plugins/logging";
import { logWarn } from "@/chat/logging";
import { mapBounded } from "@/fan-out";

export type ThreadWork = {
  assignedIds: string[];
  failed: boolean;
  finishedAtById: Record<string, string>;
  unfinishedIds: string[];
};

export type ThreadDoneInput = {
  assignedWork?: boolean;
  finishedWorkAt?: string | undefined;
  lastUserMessageAt?: string | undefined;
  unfinishedWork?: boolean;
};

export function isThreadWorkDone(
  conversation: ThreadDoneInput,
  cutoffMs: number,
): boolean {
  if (conversation.unfinishedWork) return false;
  if (!conversation.assignedWork) return true;
  const finishedAt = Date.parse(conversation.finishedWorkAt ?? "");
  if (!Number.isFinite(finishedAt) || finishedAt > cutoffMs) return false;
  const lastUserMessageAt = Date.parse(conversation.lastUserMessageAt ?? "");
  return !(
    Number.isFinite(lastUserMessageAt) && lastUserMessageAt > finishedAt
  );
}

function workOwners(
  conversationIds: string[],
  tree: ReadonlyMap<string, ThreadTreeNode>,
): Map<string, string> {
  const owners = new Map(conversationIds.map((id) => [id, id]));
  for (const child of tree.values()) {
    if (child.rootConversationId && !owners.has(child.conversationId)) {
      owners.set(child.conversationId, child.rootConversationId);
    }
  }
  return owners;
}

export async function listThreadWork(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  conversationIds: string[],
  tree?: ReadonlyMap<string, ThreadTreeNode>,
): Promise<ThreadWork> {
  if (conversationIds.length === 0) {
    return {
      assignedIds: [],
      failed: false,
      finishedAtById: {},
      unfinishedIds: [],
    };
  }
  const owners = workOwners(
    conversationIds,
    tree ?? (await readThreadTrees(app.sql.db(), conversationIds)),
  );
  const queriedIds = [...owners.keys()];
  const assigned = new Set<string>();
  const finishedAtById = new Map<string, string>();
  const unfinished = new Set<string>();
  let failed = false;
  await mapBounded(app.plugins, async (plugin) => {
    const hook = plugin.hooks?.unfinishedWork;
    if (!hook) return;
    try {
      const result = await hook({
        codeChanges: createPluginCodeChanges(app, plugin.manifest.name),
        threadIds: queriedIds,
        db: app.sql.db(),
        log: createPluginLogger(plugin.manifest.name),
        plugin: { name: plugin.manifest.name },
        cache: createPluginCache(app, plugin.manifest.name),
      });
      for (const workId of result.threadIds) {
        const conversationId = owners.get(workId);
        if (!conversationId) continue;
        unfinished.add(conversationId);
        assigned.add(conversationId);
      }
      for (const workId of result.assignedThreadIds ?? []) {
        const conversationId = owners.get(workId);
        if (conversationId) assigned.add(conversationId);
      }
      for (const [workId, finishedAt] of Object.entries(
        result.finishedWorkAtByThreadId ?? {},
      )) {
        const conversationId = owners.get(workId);
        if (!conversationId) continue;
        const time = Date.parse(finishedAt);
        if (!Number.isFinite(time)) continue;
        const current = finishedAtById.get(conversationId);
        if (!current || time > Date.parse(current)) {
          finishedAtById.set(conversationId, finishedAt);
        }
      }
    } catch (error) {
      failed = true;
      logWarn("plugin.unfinished_work.hook.failed", {
        "app.plugin.name": plugin.manifest.name,
        "exception.message":
          error instanceof Error ? error.message : String(error),
      });
    }
  });
  return {
    assignedIds: conversationIds.filter((conversationId) =>
      assigned.has(conversationId),
    ),
    failed,
    finishedAtById: Object.fromEntries(
      conversationIds.flatMap((conversationId) => {
        const finishedAt = finishedAtById.get(conversationId);
        return finishedAt ? [[conversationId, finishedAt]] : [];
      }),
    ),
    unfinishedIds: conversationIds.filter((conversationId) =>
      unfinished.has(conversationId),
    ),
  };
}

export async function listUnfinishedWork(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  conversationIds: string[],
): Promise<string[]> {
  return (await listThreadWork(app, conversationIds)).unfinishedIds;
}
