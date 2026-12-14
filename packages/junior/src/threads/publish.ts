import { randomUUID } from "node:crypto";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { ownLocalDestination } from "@/threads/destination";
import type { Location } from "@/threads/location";
import { ensureThreadRow } from "@/threads/sql/thread-row";
import {
  destinationUpsertFromDestination,
  upsertDestination,
} from "@/threads/sql/destination-upsert";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import { mapBounded } from "@/fan-out";
import { publishTreeVisibility } from "@/threads/sql/privacy";
import { withThreadMutationLock } from "@/threads/sql/store";
import { slackIngressLockKey } from "@/chat/ingress/slack-webhook";
import { withLock } from "@/chat/state/locks";
import { moveThreadToFinalDestination } from "@/chat/task-execution/store";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorThreadBindings, juniorThreads } from "@/db/schema";

/** What `publishThread` did. */
export type PublishThreadResult =
  /** It is public now. `location` is the Location that it left, if any. */
  | { status: "published"; location?: Location }
  /** It was already public. Nothing changed. */
  | { status: "public" }
  /** No root with the id, or the root is in a Space. */
  | { status: "not_found" }
  /** A Slack message to its thread held the thread too long. */
  | { status: "busy" };

/**
 * Give each Slack thread that a Conversation leaves to a new, empty
 * Conversation, so the next mention there starts fresh work at the thread's
 * audience. Input in the thread never reaches the Conversation that left
 * again. A thread that another Conversation owns stays with it.
 */
async function releaseSlackThreads(
  executor: JuniorSqlDatabase,
  conversationId: string,
  location: Location | null,
  atMs: number,
): Promise<void> {
  const db = executor.db();
  const owned = await db
    .select({
      providerConversationId: juniorThreadBindings.providerConversationId,
      providerDestinationId: juniorThreadBindings.providerDestinationId,
      providerTenantId: juniorThreadBindings.providerTenantId,
    })
    .from(juniorThreadBindings)
    .where(
      and(
        eq(juniorThreadBindings.conversationId, conversationId),
        eq(juniorThreadBindings.provider, "slack"),
      ),
    );
  const threads = new Map(
    owned.map((thread) => [
      `${thread.providerTenantId}:${thread.providerDestinationId}:${thread.providerConversationId}`,
      thread,
    ]),
  );
  // An unbound thread routes to the Conversation by its id, so bind it too.
  if (location?.provider === "slack" && location.threadTs) {
    threads.set(
      `${location.teamId}:${location.channelId}:${location.threadTs}`,
      {
        providerConversationId: location.threadTs,
        providerDestinationId: location.channelId,
        providerTenantId: location.teamId,
      },
    );
  }
  if (threads.size === 0) return;
  // The id has no `slack:` prefix, so nothing reads a thread from it.
  const successors = [...threads.values()].map((thread) => ({
    ...thread,
    conversationId: `slack-thread:${randomUUID()}`,
  }));
  await mapBounded(successors, (successor) =>
    ensureThreadRow(executor, successor.conversationId, atMs, {
      activity: "preserve",
    }),
  );
  await db
    .insert(juniorThreadBindings)
    .values(
      successors.map((successor) => ({
        ...successor,
        createdAt: new Date(atMs),
        provider: "slack",
      })),
    )
    .onConflictDoUpdate({
      target: [
        juniorThreadBindings.provider,
        juniorThreadBindings.providerTenantId,
        juniorThreadBindings.providerDestinationId,
        juniorThreadBindings.providerConversationId,
      ],
      set: { conversationId: sql`excluded.conversation_id` },
      setWhere: eq(juniorThreadBindings.conversationId, conversationId),
    });
}

/**
 * Make a private root with no Space and its tree public, once. The root
 * leaves its Location, which has the old audience, for its own Destination.
 * It holds the thread's ingress lock, so no Slack message joins meanwhile.
 * The caller checks who may publish and tells the Location.
 */
export async function publishThread(
  app: Pick<AppContext, "sql" | "state">,
  conversationId: string,
): Promise<PublishThreadResult> {
  const [root] = await app.sql
    .db()
    .select({ location: juniorThreads.location })
    .from(juniorThreads)
    .where(rootWithoutSpace(conversationId));
  if (!root) return { status: "not_found" };
  const location = root.location;
  if (location?.provider !== "slack" || !location.threadTs) {
    return await publishTree(app, conversationId);
  }
  const locked = await withLock(
    app.state,
    slackIngressLockKey(`slack:${location.channelId}:${location.threadTs}`),
    async () => {
      const result = await publishTree(app, conversationId);
      // Replies without a mention no longer join any Conversation.
      if (result.status === "published") {
        await app.state.unsubscribe(
          `slack:${location.channelId}:${location.threadTs}`,
        );
      }
      return result;
    },
    { waitMs: 5_000 },
  );
  return locked.acquired ? locked.value : { status: "busy" };
}

function rootWithoutSpace(conversationId: string) {
  return and(
    eq(juniorThreads.conversationId, conversationId),
    isNull(juniorThreads.parentConversationId),
    isNull(juniorThreads.spaceId),
  );
}

/**
 * Publish while Runs in the tree may still work. Their copy of the old
 * Destination is ignored, and the pause keeps their replies out of the
 * Location. Input that waits is part of the history that becomes public.
 */
async function publishTree(
  app: Pick<AppContext, "sql" | "state">,
  conversationId: string,
): Promise<PublishThreadResult> {
  const executor = app.sql;
  let result: PublishThreadResult = { status: "not_found" };
  await moveThreadToFinalDestination({
    conversationId,
    destination: ownLocalDestination(conversationId),
    state: app.state,
    move: async () =>
      await withThreadMutationLock(executor, conversationId, async () => {
        const db = executor.db();
        const [root] = await db
          .select({
            location: juniorThreads.location,
            visibility: juniorThreads.visibility,
          })
          .from(juniorThreads)
          .where(rootWithoutSpace(conversationId));
        if (!root) return false;
        if (root.visibility === "public") {
          result = { status: "public" };
          return false;
        }
        const nowMs = Date.now();
        await publishTreeVisibility(executor, conversationId);
        const own = await upsertDestination(
          db,
          destinationUpsertFromDestination({
            conversationId,
            destination: ownLocalDestination(conversationId),
            visibility: "public",
          }),
          nowMs,
        );
        // Every Conversation in a tree has its root's place. The channel name
        // is the old audience's.
        await db
          .update(juniorThreads)
          .set({
            channelName: null,
            destinationId: own?.id ?? null,
            location: null,
            detailVersion: nextDetailVersion,
          })
          .where(
            or(
              eq(juniorThreads.conversationId, conversationId),
              eq(juniorThreads.rootConversationId, conversationId),
            ),
          );
        // Only a root stores the pause. It stops a Run that still holds the
        // Location from posting there.
        await db
          .update(juniorThreads)
          .set({
            deliveryPausedAt: new Date(nowMs),
            detailVersion: nextDetailVersion,
          })
          .where(eq(juniorThreads.conversationId, conversationId));
        await releaseSlackThreads(
          executor,
          conversationId,
          root.location,
          nowMs,
        );
        result = {
          status: "published",
          ...(root.location ? { location: root.location } : undefined),
        };
        return true;
      }),
  });
  return result;
}
