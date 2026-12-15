import type { AppContext } from "@/app/context-types";
import { readLastUserMessageAtByThread } from "@/threads/user-message-activity";
import { rootThreadIsArchived } from "@/threads/sql/participants";
import {
  isThreadWorkDone,
  listThreadWork,
} from "@/chat/plugins/unfinished-work";
import type { WorkState } from "./model";

export async function readSegmentState(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  threadId: string,
  nowMs: number,
): Promise<{ workState: WorkState; archived: boolean }> {
  const [work, conversation, rootArchived] = await Promise.all([
    listThreadWork(app, [threadId]),
    app.stores.conversations.get({ conversationId: threadId }),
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
