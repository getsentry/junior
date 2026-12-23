import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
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
import { withStatementTimeout } from "@/db/statement-timeout";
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
import { touchThreadDetail } from "@/db/thread-detail-version";
import { withThreadEventLock } from "@/thread-events/lock";
import { PURGED_SEARCH_WATERMARK } from "@/thread-events/search-watermark";
import { deleteMessageLinks } from "./message-links";
import { withThreadMutationLock } from "./store";
import { isPublicThread } from "@/threads/sql/privacy";

// TODO(dcramer): Delete with the migration that drops the table.
const juniorThreadBriefs = pgTable("junior_conversation_briefs", {
  threadId: text("conversation_id").notNull(),
});

export interface ExpiredRoot {
  threadId: string;
  visibility: ThreadPrivacy | null;
}

export interface PurgeTreeResult {
  purged: boolean;
  conversations: number;
}

interface ThreadTreeRow {
  threadId: string;
  parentThreadId: string | null;
}

async function discoverThreadTree(
  executor: JuniorSqlDatabase,
  root: ThreadTreeRow,
): Promise<ThreadTreeRow[]> {
  const all = new Map<string, ThreadTreeRow>([[root.threadId, root]]);
  let frontier = [root.threadId];
  /* oxlint-disable no-await-in-loop -- Each level reads the children of the level before. */
  while (frontier.length > 0) {
    const children = await executor
      .db()
      .select({
        threadId: juniorThreads.threadId,
        parentThreadId: juniorThreads.parentThreadId,
      })
      .from(juniorThreads)
      .where(inArray(juniorThreads.parentThreadId, frontier))
      .orderBy(asc(juniorThreads.threadId));
    frontier = [];
    for (const child of children) {
      if (!all.has(child.threadId)) {
        all.set(child.threadId, child);
        frontier.push(child.threadId);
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
    .select({ threadId: juniorThreads.threadId })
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

const EXPIRED_ROOTS_STATEMENT_TIMEOUT_MS = 120_000;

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
  const expiredTrees = db.$with("expired_trees").as(
    db
      .select({
        threadId: sql<string>`${root.threadId}`.as("thread_id"),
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
    exists(
      db
        .select({ one: sql`1` })
        .from(juniorThreadEvents)
        .where(eq(juniorThreadEvents.threadId, node.threadId)),
    ),
    inArray(
      node.threadId,
      db
        .select({ id: juniorAgentBindings.parentThreadId })
        .from(juniorAgentBindings),
    ),
    inArray(
      node.threadId,
      db
        .select({ id: juniorAgentBindings.childThreadId })
        .from(juniorAgentBindings),
    ),
    inArray(
      node.threadId,
      db
        .select({ id: inboxItemOwnerThreadId() })
        .from(juniorInboxItems)
        .where(
          and(
            eq(juniorInboxItems.status, "open"),
            not(inboxItemAddedByAnyAutomation()),
          ),
        ),
    ),
    inArray(
      node.threadId,
      db.select({ id: juniorTurns.threadId }).from(juniorTurns),
    ),
    inArray(
      node.threadId,
      db.select({ id: juniorTurnInbox.threadId }).from(juniorTurnInbox),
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
            .select({ id: juniorThreadBriefs.threadId })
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
            db
              .select({ id: inboxItemOwnerThreadId() })
              .from(juniorInboxItems)
              .$dynamic(),
          ).where(
            and(
              inboxItemIsPrivate(),
              or(
                ne(juniorInboxItems.status, "open"),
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
            .from(juniorThreadEvents)
            .where(
              and(
                eq(juniorThreadEvents.threadId, fork.threadId),
                eq(juniorThreadEvents.type, HISTORY_BASE_TYPE),
              ),
            ),
        ),
      ),
    );
  return await withStatementTimeout(
    db,
    EXPIRED_ROOTS_STATEMENT_TIMEOUT_MS,
    async (tx) => {
      return await tx
        .with(expiredTrees)
        .select({
          threadId: expiredTrees.threadId,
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
                  and(eq(treeRootId(node), expiredTrees.threadId), nodeHasWork),
                ),
            ),
            notInArray(expiredTrees.threadId, forkReadRoots),
          ),
        )
        .orderBy(asc(expiredTrees.lastActivityAt), asc(expiredTrees.threadId))
        .limit(Math.max(0, args.limit));
    },
  );
}

export async function purgeThreadTree(
  app: Pick<BaseContext, "sql"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  args: {
    rootThreadId: string;
    scrubMetadata?: boolean;
    scrubMetadataFromRootVisibility?: boolean;
    nowMs: number;
    retention?: { privateWindowMs: number; publicWindowMs: number };
  },
): Promise<PurgeTreeResult> {
  return await withThreadMutationLock(app.sql, args.rootThreadId, async () => {
    const initialRoots = await app.sql
      .db()
      .select({
        threadId: juniorThreads.threadId,
        parentThreadId: juniorThreads.parentThreadId,
      })
      .from(juniorThreads)
      .where(eq(juniorThreads.threadId, args.rootThreadId));
    const initialRoot = initialRoots[0];
    if (
      !initialRoot ||
      (args.retention && initialRoot.parentThreadId !== null)
    ) {
      return { purged: false, conversations: 0 };
    }
    const tree = await discoverThreadTree(app.sql, initialRoot);

    return await withThreadEventLock(app.sql, args.rootThreadId, async () => {
      /* oxlint-disable no-await-in-loop -- Take event locks in id order so writers cannot deadlock. */
      const childIds = tree
        .slice(1)
        .map((thread) => thread.threadId)
        .sort();
      for (const childId of childIds) {
        await withThreadEventLock(app.sql, childId, async () => undefined);
      }
      /* oxlint-enable no-await-in-loop */

      const roots = await app.sql
        .db()
        .select({
          threadId: juniorThreads.threadId,
          parentThreadId: juniorThreads.parentThreadId,
          visibility: juniorThreads.visibility,
        })
        .from(juniorThreads)
        .where(eq(juniorThreads.threadId, args.rootThreadId))
        .for("update");
      const root = roots[0];
      if (!root || (args.retention && root.parentThreadId !== null)) {
        return { purged: false, conversations: 0 };
      }
      const isPublic = root.visibility === "public";
      const resolvedScrubMetadata = args.scrubMetadataFromRootVisibility
        ? !isPublic
        : args.scrubMetadata;
      const ids = tree.map((thread) => thread.threadId);
      if (args.retention) {
        const currentActivity = await app.sql
          .db()
          .select({
            threadId: juniorThreads.threadId,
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
          ...currentActivity.map((thread) => thread.lastActivityAt.getTime()),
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
            inArray(juniorAgentBindings.parentThreadId, ids),
            inArray(juniorAgentBindings.childThreadId, ids),
          ),
        );
      await dismissOpenInboxItems(app.sql.db(), {
        ownerThreadIds: ids,
        nowMs: args.nowMs,
        reason: "Thread purged",
      });
      await purgePluginThreadContent(app, app.sql.db(), ids);
      await requestAttachmentDeletion(app.sql, ids, args.nowMs);
      const scrubMetadata = args.retention ? !isPublic : resolvedScrubMetadata;
      await app.sql
        .db()
        .update(juniorThreads)
        .set({
          transcriptPurgedAt: new Date(args.nowMs),
          ...PURGED_SEARCH_WATERMARK,
          lastEventSeq: null,
          firstEventAt: null,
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
          .where(inArray(juniorThreadBriefs.threadId, ids));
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
              inArray(juniorQuestions.threadId, ids),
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
    });
  });
}
