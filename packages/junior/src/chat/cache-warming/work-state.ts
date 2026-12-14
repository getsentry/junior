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
  conversationId: string,
  nowMs: number,
): Promise<{ workState: WorkState; archived: boolean }> {
  const [work, conversation, rootArchived] = await Promise.all([
    listThreadWork(app, [conversationId]),
    app.stores.conversations.get({ conversationId }),
    rootThreadIsArchived(app.sql, conversationId),
  ]);
  const archived = rootArchived || conversation?.archivedAtMs !== undefined;
  if (work.failed || !work.assignedIds.includes(conversationId)) {
    return { workState: "none", archived };
  }
  if (work.unfinishedIds.includes(conversationId)) {
    return { workState: "open", archived };
  }
  const lastUserMessageAt = (
    await readLastUserMessageAtByThread(app.sql.db(), [conversationId])
  ).get(conversationId);
  const done = isThreadWorkDone(
    {
      assignedWork: true,
      finishedWorkAt: work.finishedAtById[conversationId],
      lastUserMessageAt,
    },
    nowMs,
  );
  return { workState: done ? "done" : "none", archived };
}
