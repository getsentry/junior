import type { AppContext } from "@/app/context-types";
import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  ne,
  not,
  notExists,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  inboxItemIsPrivate,
  inboxItemOwnedByThreads,
  inboxItemOwnerThreadId,
  joinInboxItemOwner,
} from "@/inbox/owner";
import { alias, pgTable, text, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { JuniorSqlDatabase } from "@/db/db";
import type { ThreadPrivacy } from "@/chat/thread-privacy";
import { requestAttachmentDeletion } from "@/chat/attachments/store";
import { inboxItemAddedByAnyAutomation } from "@/inbox/access";
import { itemQuestion } from "@/inbox/question-content";
import { dismissOpenInboxItems } from "@/inbox/store";
import { purgePluginThreadContent } from "@/chat/plugins/purge-threads";
import { purgeTurns } from "@/core/turn/purge";
import { HISTORY_BASE_TYPE } from "@/core/history/items";
import {
  juniorThreadEvents,
  juniorThreadEmbeddings,
  juniorThreads,
  juniorAgentBindings,
  juniorInboxItems,
  juniorQuestions,
  juniorTurnInbox,
  juniorTurns,
} from "@/db/schema";
import { touchThreadDetail } from "./detail-version";
import { withThreadEventLock } from "@/thread-events/lock";
import { PURGED_SEARCH_WATERMARK } from "@/thread-events/search-watermark";
import { deleteMessageLinks } from "./message-links";
import { withThreadMutationLock } from "./store";
import { isPublicThread } from "@/threads/sql/privacy";

// TODO(dcramer): Delete with the migration that drops the table.
const juniorThreadBriefs = pgTable("junior_conversation_briefs", {
  conversationId: text("conversation_id").notNull(),
});

export interface ExpiredRoot {
  conversationId: string;
  visibility: ThreadPrivacy | null;
}

export interface PurgeTreeResult {
  purged: boolean;
  conversations: number;
}

interface ThreadTreeRow {
  conversationId: string;
  parentConversationId: string | null;
}

async function discoverThreadTree(
  executor: JuniorSqlDatabase,
  root: ThreadTreeRow,
): Promise<ThreadTreeRow[]> {
  const all = new Map<string, ThreadTreeRow>([[root.conversationId, root]]);
  let frontier = [root.conversationId];
  /* oxlint-disable no-await-in-loop -- Each level reads the children of the level before. */
  while (frontier.length > 0) {
    const children = await executor
      .db()
      .select({
        conversationId: juniorThreads.threadId,
        parentConversationId: juniorThreads.parentThreadId,
      })
      .from(juniorThreads)
      .where(inArray(juniorThreads.parentThreadId, frontier))
      .orderBy(asc(juniorThreads.threadId));
    frontier = [];
    for (const child of children) {
      if (!all.has(child.conversationId)) {
        all.set(child.conversationId, child);
        frontier.push(child.conversationId);
      }
    }
  }
  /* oxlint-enable no-await-in-loop */
  return [...all.values()];
}

async function forkReadsThreads(
  executor: JuniorSqlDatabase,
  ids: string[],
): Promise<boolean> {
  const [reader] = await executor
    .db()
    .select({ conversationId: juniorThreads.threadId })
    .from(juniorThreads)
    .innerJoin(
      juniorThreadEvents,
      and(
        eq(juniorThreadEvents.threadId, juniorThreads.threadId),
        eq(juniorThreadEvents.type, HISTORY_BASE_TYPE),
      ),
    )
    .where(inArray(juniorThreads.forkedFromThreadId, ids))
    .limit(1);
  return reader !== undefined;
}

function treeRootId(thread: {
  rootThreadId: AnyPgColumn;
  threadId: AnyPgColumn;
}): SQL<string> {
  return sql<string>`coalesce(${thread.rootThreadId}, ${thread.threadId})`;
}

export async function selectExpiredRoots(
  executor: JuniorSqlDatabase,
  args: {
    nowMs: number;
    publicWindowMs: number;
    privateWindowMs: number;
    limit: number;
  },
): Promise<ExpiredRoot[]> {
  const db = executor.db();
  const publicCutoff = new Date(args.nowMs - args.publicWindowMs).toISOString();
  const privateCutoff = new Date(
    args.nowMs - args.privateWindowMs,
  ).toISOString();
  const root = alias(juniorThreads, "root");
  const node = alias(juniorThreads, "node");
  const fork = alias(juniorThreads, "fork");
  const source = alias(juniorThreads, "source");
  const events = juniorThreadEvents;
  const items = juniorInboxItems;
  const expiredTrees = db.$with("expired_trees").as(
    db
      .select({
        conversationId: sql<string>`${root.threadId}`.as("conversation_id"),
        visibility: sql<ThreadPrivacy | null>`${root.visibility}`.as(
          "visibility",
        ),
        lastActivityAt: max(node.lastActivityAt).as("last_activity_at"),
      })
      .from(root)
      .innerJoin(node, eq(treeRootId(node), root.threadId))
      .where(isNull(root.parentThreadId))
      .groupBy(root.threadId, root.visibility)
      .having(
        lt(
          max(node.lastActivityAt),
          sql`case when ${isPublicThread(root)} then ${publicCutoff}::timestamptz else ${privateCutoff}::timestamptz end`,
        ),
      ),
  );
  const treeIsPrivate = or(
    isNull(expiredTrees.visibility),
    ne(expiredTrees.visibility, "public"),
  );
  const nodeHasWork = or(
    and(
      or(isNull(node.transcriptPurgedAt), node.eventsAfterPurge),
      exists(
        db
          .select({ one: sql`1` })
          .from(events)
          .where(eq(events.threadId, node.threadId)),
      ),
    ),
    inArray(
      node.threadId,
      db
        .select({ id: juniorAgentBindings.parentConversationId })
        .from(juniorAgentBindings),
    ),
    inArray(
      node.threadId,
      db
        .select({ id: juniorAgentBindings.childConversationId })
        .from(juniorAgentBindings),
    ),
    inArray(
      node.threadId,
      db
        .select({ id: inboxItemOwnerThreadId() })
        .from(items)
        .where(
          and(eq(items.status, "open"), not(inboxItemAddedByAnyAutomation())),
        ),
    ),
    inArray(
      node.threadId,
      db.select({ id: juniorTurns.conversationId }).from(juniorTurns),
    ),
    inArray(
      node.threadId,
      db.select({ id: juniorTurnInbox.conversationId }).from(juniorTurnInbox),
    ),
    and(
      treeIsPrivate,
      or(
        isNotNull(node.summary),
        isNotNull(node.title),
        isNotNull(node.channelName),
        isNotNull(node.actor),
        inArray(
          node.threadId,
          db
            .select({ id: juniorThreadBriefs.conversationId })
            .from(juniorThreadBriefs),
        ),
        inArray(
          node.threadId,
          db
            .select({ id: juniorThreadEmbeddings.threadId })
            .from(juniorThreadEmbeddings),
        ),
        inArray(
          node.threadId,
          joinInboxItemOwner(
            db.select({ id: inboxItemOwnerThreadId() }).from(items).$dynamic(),
          ).where(
            and(
              inboxItemIsPrivate(),
              or(
                ne(items.status, "open"),
                not(inboxItemAddedByAnyAutomation()),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  const forkReadRoots = db
    .select({ id: treeRootId(source) })
    .from(fork)
    .innerJoin(source, eq(source.threadId, fork.forkedFromThreadId))
    .where(
      and(
        isNotNull(fork.forkedFromThreadId),
        exists(
          db
            .select({ one: sql`1` })
            .from(events)
            .where(
              and(
                eq(events.threadId, fork.threadId),
                eq(events.type, HISTORY_BASE_TYPE),
              ),
            ),
        ),
      ),
    );
  const rows = await db
    .with(expiredTrees)
    .select({
      conversationId: expiredTrees.conversationId,
      visibility: expiredTrees.visibility,
    })
    .from(expiredTrees)
    .where(
      and(
        exists(
          db
            .select({ one: sql`1` })
            .from(node)
            .where(
              and(
                eq(treeRootId(node), expiredTrees.conversationId),
                nodeHasWork,
              ),
            ),
        ),
        notInArray(expiredTrees.conversationId, forkReadRoots),
      ),
    )
    .orderBy(asc(expiredTrees.lastActivityAt), asc(expiredTrees.conversationId))
    .limit(Math.max(0, args.limit));
  return rows;
}

export async function purgeThreadTree(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    rootConversationId: string;
    scrubMetadata?: boolean;
    scrubMetadataFromRootVisibility?: boolean;
    nowMs: number;
    retention?: { privateWindowMs: number; publicWindowMs: number };
  },
): Promise<PurgeTreeResult> {
  return await withThreadMutationLock(
    app.sql,
    args.rootConversationId,
    async () => {
      const initialRoots = await app.sql
        .db()
        .select({
          conversationId: juniorThreads.threadId,
          parentConversationId: juniorThreads.parentThreadId,
        })
        .from(juniorThreads)
        .where(eq(juniorThreads.threadId, args.rootConversationId));
      const initialRoot = initialRoots[0];
      if (
        !initialRoot ||
        (args.retention && initialRoot.parentConversationId !== null)
      ) {
        return { purged: false, conversations: 0 };
      }
      const tree = await discoverThreadTree(app.sql, initialRoot);

      return await withThreadEventLock(
        app.sql,
        args.rootConversationId,
        async () => {
          /* oxlint-disable no-await-in-loop -- Take event locks in id order so writers cannot deadlock. */
          const childIds = tree
            .slice(1)
            .map((thread) => thread.conversationId)
            .sort();
          for (const childId of childIds) {
            await withThreadEventLock(app.sql, childId, async () => undefined);
          }
          /* oxlint-enable no-await-in-loop */

          const roots = await app.sql
            .db()
            .select({
              conversationId: juniorThreads.threadId,
              parentConversationId: juniorThreads.parentThreadId,
              visibility: juniorThreads.visibility,
            })
            .from(juniorThreads)
            .where(eq(juniorThreads.threadId, args.rootConversationId))
            .for("update");
          const root = roots[0];
          if (!root || (args.retention && root.parentConversationId !== null)) {
            return { purged: false, conversations: 0 };
          }
          const isPublic = root.visibility === "public";
          const resolvedScrubMetadata = args.scrubMetadataFromRootVisibility
            ? !isPublic
            : args.scrubMetadata;
          const ids = tree.map((thread) => thread.conversationId);
          if (args.retention) {
            const currentActivity = await app.sql
              .db()
              .select({
                conversationId: juniorThreads.threadId,
                lastActivityAt: juniorThreads.lastActivityAt,
              })
              .from(juniorThreads)
              .where(inArray(juniorThreads.threadId, ids));
            if (currentActivity.length !== ids.length) {
              return { purged: false, conversations: 0 };
            }
            const windowMs = isPublic
              ? args.retention.publicWindowMs
              : args.retention.privateWindowMs;
            const effectiveLastActivityAt = Math.max(
              ...currentActivity.map((thread) =>
                thread.lastActivityAt.getTime(),
              ),
            );
            if (effectiveLastActivityAt >= args.nowMs - windowMs) {
              return { purged: false, conversations: 0 };
            }
          }
          if (await forkReadsThreads(app.sql, ids)) {
            return { purged: false, conversations: 0 };
          }
          await app.sql
            .db()
            .delete(juniorThreadEvents)
            .where(inArray(juniorThreadEvents.threadId, ids));
          await deleteMessageLinks(app.sql, ids);
          await purgeTurns({ executor: app.sql }, ids);
          await app.sql
            .db()
            .delete(juniorAgentBindings)
            .where(
              or(
                inArray(juniorAgentBindings.parentConversationId, ids),
                inArray(juniorAgentBindings.childConversationId, ids),
              ),
            );
          await dismissOpenInboxItems(app.sql.db(), {
            ownerConversationIds: ids,
            nowMs: args.nowMs,
            reason: "Thread purged",
          });
          await purgePluginThreadContent(app, app.sql.db(), ids);
          await requestAttachmentDeletion(app.sql, ids, args.nowMs);
          const scrubMetadata = args.retention
            ? !isPublic
            : resolvedScrubMetadata;
          await app.sql
            .db()
            .update(juniorThreads)
            .set({
              transcriptPurgedAt: new Date(args.nowMs),
              eventsAfterPurge: false,
              ...PURGED_SEARCH_WATERMARK,
              ...(scrubMetadata
                ? {
                    title: null,
                    channelName: null,
                    actor: null,
                    summary: null,
                    metadataThroughSeq: null,
                  }
                : undefined),
            })
            .where(inArray(juniorThreads.threadId, ids));
          if (scrubMetadata) {
            await app.sql
              .db()
              .delete(juniorThreadBriefs)
              .where(inArray(juniorThreadBriefs.conversationId, ids));
            await app.sql
              .db()
              .delete(juniorThreadEmbeddings)
              .where(inArray(juniorThreadEmbeddings.threadId, ids));
            await app.sql
              .db()
              .delete(juniorInboxItems)
              .where(
                and(
                  inboxItemOwnedByThreads(ids),
                  inArray(
                    juniorInboxItems.id,
                    joinInboxItemOwner(
                      app.sql
                        .db()
                        .select({ id: juniorInboxItems.id })
                        .from(juniorInboxItems)
                        .$dynamic(),
                    ).where(
                      and(inboxItemOwnedByThreads(ids), inboxItemIsPrivate()),
                    ),
                  ),
                  or(
                    ne(juniorInboxItems.status, "open"),
                    not(inboxItemAddedByAnyAutomation()),
                  ),
                ),
              );
            await app.sql
              .db()
              .delete(juniorQuestions)
              .where(
                and(
                  inArray(juniorQuestions.conversationId, ids),
                  notExists(
                    app.sql
                      .db()
                      .select({ id: juniorInboxItems.id })
                      .from(juniorInboxItems)
                      .where(itemQuestion),
                  ),
                ),
              );
          }
          await touchThreadDetail(app.sql.db(), ids);
          return { purged: true, conversations: ids.length };
        },
      );
    },
  );
}
