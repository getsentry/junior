/**
 * Watch ownership for the watch tools. A Conversation owns its own watches and
 * the watches of every child agent below it, at any depth. A child agent still
 * manages its own watches. It never owns the watches of its parent or of a
 * sibling. Delivery does not change: each watch still wakes the Conversation
 * that created it.
 */
import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/chat/fan-out";
import {
  listDescendantAgents,
  type DescendantAgent,
} from "@/chat/child-agents/list";
import { addConversationNote } from "@/chat/conversations/notes";
import {
  cancelWatch,
  getWatch,
  listWatches,
  type Watch,
} from "@/chat/events/store";

/** An active watch and the child agent that created it, if not the owner. */
export type OwnedWatch = {
  /** Absent when the current Conversation created the watch. */
  childAgent?: DescendantAgent;
  watch: Watch;
};

/** List the active watches that one Conversation owns, oldest first. */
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

/**
 * Find one watch by id in any status. Returns undefined when the Conversation
 * does not own it.
 */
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

/**
 * Stop one watch that the Conversation owns. When the watch belongs to a child
 * agent below it, the child gets a Conversation note, so its next Turn knows
 * that the watch stopped. The note never starts a Turn. Returns the watch
 * after the stop, or undefined when it does not exist.
 */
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
    await addConversationNote(app, {
      conversationId: stopped.conversationId,
      createdAtMs: stopped.updatedAtMs,
      key: `watch_stopped:${stopped.id}`,
      text: `A parent agent stopped your watch ${stopped.id}. It will not wake you again. Label: ${stopped.label}`,
    });
  }
  return stopped;
}
