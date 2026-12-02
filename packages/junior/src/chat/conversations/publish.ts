import { randomUUID } from "node:crypto";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { ownLocalDestination } from "@/chat/conversations/destination";
import type { Location } from "@/chat/conversations/location";
import { ensureConversationRow } from "@/chat/conversations/sql/conversation-row";
import {
  destinationUpsertFromDestination,
  upsertDestination,
} from "@/chat/conversations/sql/destination-upsert";
import { nextDetailVersion } from "@/chat/conversations/sql/detail-version";
import { mapBounded } from "@/chat/fan-out";
import { publishTreeVisibility } from "@/chat/conversations/sql/privacy";
import { withConversationMutationLock } from "@/chat/conversations/sql/store";
import { withLock } from "@/chat/state/locks";
import { moveConversationToFinalDestination } from "@/chat/task-execution/store";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorConversationBindings, juniorConversations } from "@/db/schema";

/** What `publishConversation` did. */
export type PublishConversationResult =
  /** It is public now. `location` is the Location that it left, if any. */
  | { status: "published"; location?: Location }
  /** It was already public. Nothing changed. */
  | { status: "public" }
  /** No root with the id, or the root is in a Space. */
  | { status: "not_found" }
  /** A Slack message to its thread held the thread too long. */
  | { status: "busy" };

type SlackLocation = Extract<Location, { provider: "slack" }>;

/** The ingress lock key of a Slack thread, as the Slack webhook takes it. */
function slackIngressLockKey(location: SlackLocation): string {
  return `slack:ingress:slack:${location.channelId}:${location.threadTs}`;
}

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
      providerConversationId: juniorConversationBindings.providerConversationId,
      providerDestinationId: juniorConversationBindings.providerDestinationId,
      providerTenantId: juniorConversationBindings.providerTenantId,
    })
    .from(juniorConversationBindings)
    .where(
      and(
        eq(juniorConversationBindings.conversationId, conversationId),
        eq(juniorConversationBindings.provider, "slack"),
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
    ensureConversationRow(executor, successor.conversationId, atMs, {
      activity: "preserve",
    }),
  );
  await db
    .insert(juniorConversationBindings)
    .values(
      successors.map((successor) => ({
        ...successor,
        createdAt: new Date(atMs),
        provider: "slack",
      })),
    )
    .onConflictDoUpdate({
      target: [
        juniorConversationBindings.provider,
        juniorConversationBindings.providerTenantId,
        juniorConversationBindings.providerDestinationId,
        juniorConversationBindings.providerConversationId,
      ],
      set: { conversationId: sql`excluded.conversation_id` },
      setWhere: eq(juniorConversationBindings.conversationId, conversationId),
    });
}

/**
 * Make a private root with no Space and its tree public, once. The root
 * leaves its Location, which has the old audience, for its own Destination.
 * It holds the thread's ingress lock, so no Slack message joins meanwhile.
 * The caller checks who may publish and tells the Location.
 */
export async function publishConversation(
  app: Pick<AppContext, "sql" | "state">,
  conversationId: string,
): Promise<PublishConversationResult> {
  const [root] = await app.sql
    .db()
    .select({ location: juniorConversations.location })
    .from(juniorConversations)
    .where(rootWithoutSpace(conversationId));
  if (!root) return { status: "not_found" };
  const location = root.location;
  if (location?.provider !== "slack" || !location.threadTs) {
    return await publishTree(app, conversationId);
  }
  const locked = await withLock(
    app.state,
    slackIngressLockKey(location),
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
    eq(juniorConversations.conversationId, conversationId),
    isNull(juniorConversations.parentConversationId),
    isNull(juniorConversations.spaceId),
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
): Promise<PublishConversationResult> {
  const executor = app.sql;
  let result: PublishConversationResult = { status: "not_found" };
  await moveConversationToFinalDestination({
    conversationId,
    destination: ownLocalDestination(conversationId),
    state: app.state,
    move: async () =>
      await withConversationMutationLock(executor, conversationId, async () => {
        const db = executor.db();
        const [root] = await db
          .select({
            location: juniorConversations.location,
            visibility: juniorConversations.visibility,
          })
          .from(juniorConversations)
          .where(rootWithoutSpace(conversationId));
        if (!root) return false;
        if (root.visibility === "public") {
          result = { status: "public" };
          return false;
        }
        const nowMs = Date.now();
        await publishTreeVisibility(executor, conversationId);
        const own = await upsertDestination(
          executor,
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
          .update(juniorConversations)
          .set({
            channelName: null,
            destinationId: own?.id ?? null,
            location: null,
            detailVersion: nextDetailVersion,
          })
          .where(
            or(
              eq(juniorConversations.conversationId, conversationId),
              eq(juniorConversations.rootConversationId, conversationId),
            ),
          );
        // Only a root stores the pause. It stops a Run that still holds the
        // Location from posting there.
        await db
          .update(juniorConversations)
          .set({
            deliveryPausedAt: new Date(nowMs),
            detailVersion: nextDetailVersion,
          })
          .where(eq(juniorConversations.conversationId, conversationId));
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
