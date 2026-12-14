import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/fan-out";
import {
  listDescendantAgents,
  type DescendantAgent,
} from "@/chat/child-agents/list";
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
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  conversationId: string,
): Promise<OwnedWatch[]> {
  const [own, childAgents] = await Promise.all([
    listWatches(app, { conversationId }),
    listDescendantAgents(app, conversationId),
  ]);
  const childWatches = await mapBounded(childAgents, async (childAgent) =>
    (await listWatches(app, { conversationId: childAgent.conversationId })).map(
      (watch) => ({ childAgent, watch }),
    ),
  );
  return [...own.map((watch) => ({ watch })), ...childWatches.flat()].sort(
    (left, right) => left.watch.createdAtMs - right.watch.createdAtMs,
  );
}

export async function findOwnedWatch(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  input: {
    conversationId: string;
    id: string;
  },
): Promise<Watch | undefined> {
  const watch = await getWatch(app, { id: input.id });
  if (!watch || watch.conversationId === input.conversationId) {
    return watch;
  }
  const childAgents = await listDescendantAgents(app, input.conversationId);
  return childAgents.some(
    (childAgent) => childAgent.conversationId === watch.conversationId,
  )
    ? watch
    : undefined;
}

export async function stopOwnedWatch(
  app: Pick<AppContext, "config" | "state" | "stores">,
  input: {
    conversationId: string;
    watch: Watch;
  },
): Promise<Watch | undefined> {
  const { watch } = input;
  const stopped = await cancelWatch(app, {
    conversationId: watch.conversationId,
    id: watch.id,
  });
  if (
    watch.status === "active" &&
    stopped?.status === "cancelled" &&
    stopped.conversationId !== input.conversationId
  ) {
    await addThreadNote(app, {
      conversationId: stopped.conversationId,
      createdAtMs: stopped.updatedAtMs,
      key: `watch_stopped:${stopped.id}`,
      text: `A parent agent stopped your watch ${stopped.id}. It will not wake you again. Label: ${stopped.label}`,
    });
  }
  return stopped;
}
