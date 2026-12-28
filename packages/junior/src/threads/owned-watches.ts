import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import { mapBounded } from "@/fan-out";
import type { DescendantAgent } from "@/threads/sql/child-agents";
import { listDescendantAgents } from "@/threads/sql/child-agents";
import { addThreadNote } from "@/threads/notes";
import {
  cancelWatch,
  getWatch,
  listWatches,
  type Watch,
} from "@/chat/events/store";

export type OwnedWatch = {
  childAgent?: DescendantAgent;
  watch: Watch;
};

export async function listOwnedWatches(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  threadId: string,
): Promise<OwnedWatch[]> {
  const [own, childAgents] = await Promise.all([
    listWatches(app, { threadId }),
    listDescendantAgents(app, threadId),
  ]);
  const childWatches = await mapBounded(childAgents, async (childAgent) =>
    (await listWatches(app, { threadId: childAgent.threadId })).map(
      (watch) => ({ childAgent, watch }),
    ),
  );
  return [...own.map((watch) => ({ watch })), ...childWatches.flat()].sort(
    (left, right) => left.watch.createdAtMs - right.watch.createdAtMs,
  );
}

export async function findOwnedWatch(
  app: Pick<BaseContext, "sql" | "state"> & Pick<ThreadsContext, "stores">,
  input: {
    threadId: string;
    id: string;
  },
): Promise<Watch | undefined> {
  const watch = await getWatch(app, { id: input.id });
  if (!watch || watch.threadId === input.threadId) {
    return watch;
  }
  const childAgents = await listDescendantAgents(app, input.threadId);
  return childAgents.some(
    (childAgent) => childAgent.threadId === watch.threadId,
  )
    ? watch
    : undefined;
}

export async function stopOwnedWatch(
  app: Pick<BaseContext, "config" | "state"> & Pick<ThreadsContext, "stores">,
  input: {
    threadId: string;
    watch: Watch;
  },
): Promise<Watch | undefined> {
  const { watch } = input;
  const stopped = await cancelWatch(app, {
    threadId: watch.threadId,
    id: watch.id,
  });
  if (
    watch.status === "active" &&
    stopped?.status === "cancelled" &&
    stopped.threadId !== input.threadId
  ) {
    await addThreadNote(app, {
      threadId: stopped.threadId,
      createdAtMs: stopped.updatedAtMs,
      key: `watch_stopped:${stopped.id}`,
      text: `A parent agent stopped your watch ${stopped.id}. It will not wake you again. Label: ${stopped.label}`,
    });
  }
  return stopped;
}
