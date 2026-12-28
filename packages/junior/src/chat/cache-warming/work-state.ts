import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import { readLastUserMessageAtByThread } from "@/threads/user-message-activity";
import { rootThreadIsArchived } from "@/db/thread-participants";
import { isThreadWorkDone, listThreadWork } from "@/threads/unfinished-work";
import type { WorkState } from "./model";

export async function readSegmentState(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "pluginServices" | "plugins">,
  threadId: string,
  nowMs: number,
): Promise<{ workState: WorkState; archived: boolean }> {
  const [work, conversation, rootArchived] = await Promise.all([
    listThreadWork(app, [threadId]),
    app.stores.threads.get({ threadId }),
    rootThreadIsArchived(app.sql, threadId),
  ]);
  const archived = rootArchived || conversation?.archivedAtMs !== undefined;
  if (work.failed || !work.assignedIds.includes(threadId)) {
    return { workState: "none", archived };
  }
  if (work.unfinishedIds.includes(threadId)) {
    return { workState: "open", archived };
  }
  const lastUserMessageAt = (
    await readLastUserMessageAtByThread(app.sql.db(), [threadId])
  ).get(threadId);
  const done = isThreadWorkDone(
    {
      assignedWork: true,
      finishedWorkAt: work.finishedAtById[threadId],
      lastUserMessageAt,
    },
    nowMs,
  );
  return { workState: done ? "done" : "none", archived };
}
