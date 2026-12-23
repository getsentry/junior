import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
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
  thread: ThreadDoneInput,
  cutoffMs: number,
): boolean {
  if (thread.unfinishedWork) return false;
  if (!thread.assignedWork) return true;
  const finishedAt = Date.parse(thread.finishedWorkAt ?? "");
  if (!Number.isFinite(finishedAt) || finishedAt > cutoffMs) return false;
  const lastUserMessageAt = Date.parse(thread.lastUserMessageAt ?? "");
  return !(
    Number.isFinite(lastUserMessageAt) && lastUserMessageAt > finishedAt
  );
}

function workOwners(
  threadIds: string[],
  tree: ReadonlyMap<string, ThreadTreeNode>,
): Map<string, string> {
  const owners = new Map(threadIds.map((id) => [id, id]));
  for (const child of tree.values()) {
    if (child.rootThreadId && !owners.has(child.threadId)) {
      owners.set(child.threadId, child.rootThreadId);
    }
  }
  return owners;
}

export async function listThreadWork(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins">,
  threadIds: string[],
  tree?: ReadonlyMap<string, ThreadTreeNode>,
): Promise<ThreadWork> {
  if (threadIds.length === 0) {
    return {
      assignedIds: [],
      failed: false,
      finishedAtById: {},
      unfinishedIds: [],
    };
  }
  const owners = workOwners(
    threadIds,
    tree ?? (await readThreadTrees(app.sql.db(), threadIds)),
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
        const threadId = owners.get(workId);
        if (!threadId) continue;
        unfinished.add(threadId);
        assigned.add(threadId);
      }
      for (const workId of result.assignedThreadIds ?? []) {
        const threadId = owners.get(workId);
        if (threadId) assigned.add(threadId);
      }
      for (const [workId, finishedAt] of Object.entries(
        result.finishedWorkAtByThreadId ?? {},
      )) {
        const threadId = owners.get(workId);
        if (!threadId) continue;
        const time = Date.parse(finishedAt);
        if (!Number.isFinite(time)) continue;
        const current = finishedAtById.get(threadId);
        if (!current || time > Date.parse(current)) {
          finishedAtById.set(threadId, finishedAt);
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
    assignedIds: threadIds.filter((threadId) => assigned.has(threadId)),
    failed,
    finishedAtById: Object.fromEntries(
      threadIds.flatMap((threadId) => {
        const finishedAt = finishedAtById.get(threadId);
        return finishedAt ? [[threadId, finishedAt]] : [];
      }),
    ),
    unfinishedIds: threadIds.filter((threadId) => unfinished.has(threadId)),
  };
}

export async function listUnfinishedWork(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins">,
  threadIds: string[],
): Promise<string[]> {
  return (await listThreadWork(app, threadIds)).unfinishedIds;
}
