import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import { listPendingThreadSenders } from "@/chat/child-agents/pending-updates";
import { mapBounded } from "@/fan-out";
import { listChildAgents, type ChildAgent } from "@/threads/sql/child-agents";
import { getThreadStoppedAtMs } from "@/threads/stop-state";

export async function listUnreportedCoreSiblingAgents(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  parentThreadId: string,
  childThreadId: string,
): Promise<ChildAgent[]> {
  const [children, pending] = await Promise.all([
    listChildAgents(app, parentThreadId),
    listPendingThreadSenders(app, parentThreadId),
  ]);
  const unreported = await mapBounded(children, async (child) => {
    if (child.childThreadId === childThreadId) {
      return false;
    }
    if (child.running) {
      return true;
    }
    return (
      pending.has(child.childThreadId) &&
      (await getThreadStoppedAtMs(app, child.childThreadId)) === undefined
    );
  });
  return children.filter((_, index) => unreported[index]);
}
