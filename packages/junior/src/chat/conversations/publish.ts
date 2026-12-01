import { randomUUID } from "node:crypto";
import { and, eq, isNull, or } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { ownLocalDestination } from "@/chat/conversations/destination";
import type { Location } from "@/chat/conversations/location";
import { ensureConversationRow } from "@/chat/conversations/sql/conversation-row";
import {
  destinationUpsertFromDestination,
  upsertDestination,
} from "@/chat/conversations/sql/destination-upsert";
import { nextDetailVersion } from "@/chat/conversations/sql/detail-version";
import { publishTreeVisibility } from "@/chat/conversations/sql/privacy";
import { withConversationMutationLock } from "@/chat/conversations/sql/store";
import { moveIdleConversationDestination } from "@/chat/task-execution/store";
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
  /** A Run holds it, and the Run would write its old Location back. */
  | { status: "busy" };

/**
 * Give a Slack thread that a Conversation leaves to a new, empty Conversation,
 * so the next mention there starts fresh work at the thread's audience. Input
 * in the thread never reaches the Conversation that left again.
 */
async function releaseSlackThread(
  executor: JuniorSqlDatabase,
  location: Extract<Location, { provider: "slack" }>,
  atMs: number,
): Promise<void> {
  if (!location.threadTs) return;
  const next = `slack:${location.channelId}:${location.threadTs}:${randomUUID()}`;
  await ensureConversationRow(executor, next, atMs, { activity: "preserve" });
  await executor
    .db()
    .insert(juniorConversationBindings)
    .values({
      conversationId: next,
      createdAt: new Date(atMs),
      provider: "slack",
      providerConversationId: location.threadTs,
      providerDestinationId: location.channelId,
      providerTenantId: location.teamId,
    })
    .onConflictDoUpdate({
      target: [
        juniorConversationBindings.provider,
        juniorConversationBindings.providerTenantId,
        juniorConversationBindings.providerDestinationId,
        juniorConversationBindings.providerConversationId,
      ],
      set: { conversationId: next },
    });
}

/**
 * Make a private root and its tree public, once. Only a root with no Space
 * qualifies: a Space keeps the visibility that it was created with. The root
 * leaves its Location for its own Destination, because a Location such as a
 * Slack channel has the old audience. The caller checks who may publish and
 * tells the Location.
 */
export async function publishConversation(
  app: Pick<AppContext, "sql" | "state">,
  conversationId: string,
): Promise<PublishConversationResult> {
  const executor = app.sql;
  let result: PublishConversationResult = { status: "not_found" };
  const moved = await moveIdleConversationDestination({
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
          .where(
            and(
              eq(juniorConversations.conversationId, conversationId),
              isNull(juniorConversations.parentConversationId),
              isNull(juniorConversations.spaceId),
            ),
          );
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
        // Every Conversation in a tree has its root's place. A pause applies
        // only to the Location that it left.
        await db
          .update(juniorConversations)
          .set({
            deliveryPausedAt: null,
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
        if (root.location?.provider === "slack") {
          await releaseSlackThread(executor, root.location, nowMs);
        }
        result = {
          status: "published",
          ...(root.location ? { location: root.location } : undefined),
        };
        return true;
      }),
  });
  return moved === "busy" ? { status: "busy" } : result;
}
