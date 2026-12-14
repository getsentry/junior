import type { AppContext } from "@/app/context-types";
import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNull,
  ne,
  not,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import {
  inboxItemIsPrivate,
  inboxItemOwnedByThread,
  inboxItemOwnedByThreads,
  joinInboxItemOwner,
} from "@/inbox/owner";
import { pgTable, text } from "drizzle-orm/pg-core";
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
        conversationId: juniorThreads.conversationId,
        parentConversationId: juniorThreads.parentConversationId,
      })
      .from(juniorThreads)
      .where(inArray(juniorThreads.parentConversationId, frontier))
      .orderBy(asc(juniorThreads.conversationId));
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
    .select({ conversationId: juniorThreads.conversationId })
    .from(juniorThreads)
    .innerJoin(
      juniorThreadEvents,
      and(
        eq(juniorThreadEvents.conversationId, juniorThreads.conversationId),
        eq(juniorThreadEvents.type, HISTORY_BASE_TYPE),
      ),
    )
    .where(inArray(juniorThreads.forkedFromConversationId, ids))
    .limit(1);
  return reader !== undefined;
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
  const publicCutoff = new Date(args.nowMs - args.publicWindowMs).toISOString();
  const privateCutoff = new Date(
    args.nowMs - args.privateWindowMs,
  ).toISOString();
  const cutoff = sql`case when ${isPublicThread(juniorThreads)} then ${publicCutoff}::timestamptz else ${privateCutoff}::timestamptz end`;
  const effectiveLastActivityAt = sql<Date>`(
    with recursive conversation_tree(conversation_id, last_activity_at) as (
      select ${juniorThreads.conversationId}, ${juniorThreads.lastActivityAt}
      union all
      select child.conversation_id, child.last_activity_at
      from junior_conversations child
      join conversation_tree parent on child.parent_conversation_id = parent.conversation_id
    )
    select max(tree.last_activity_at) from conversation_tree tree
  )`;
  const hasTreeWork = sql`exists (
    with recursive conversation_tree(conversation_id) as (
      select ${juniorThreads.conversationId}
      union all
      select child.conversation_id
      from junior_conversations child
      join conversation_tree parent on child.parent_conversation_id = parent.conversation_id
    )
    select 1
    from conversation_tree tree
    where exists (
      select 1 from junior_conversation_events events
      where events.conversation_id = tree.conversation_id
    )
      or exists (
        select 1 from junior_agent_bindings bindings
        where bindings.parent_conversation_id = tree.conversation_id
           or bindings.child_conversation_id = tree.conversation_id
      )
      or exists (
        select 1 from ${juniorInboxItems}
        where ${inboxItemOwnedByThread(sql`tree.conversation_id`)}
          and ${juniorInboxItems.status} = 'open'
          and not ${inboxItemAddedByAnyAutomation()}
      )
      or exists (
        select 1 from junior_turns turns
        where turns.conversation_id = tree.conversation_id
      )
      or exists (
        select 1 from junior_turn_inbox inbox
        where inbox.conversation_id = tree.conversation_id
      )
      or (
        ${isPublicThread(juniorThreads)} is not true
        and (
          exists (
            select 1 from junior_conversation_briefs briefs
            where briefs.conversation_id = tree.conversation_id
          )
          or exists (
            select 1 from junior_conversations metadata
            where metadata.conversation_id = tree.conversation_id
              and metadata.summary is not null
          )
          or exists (
            select 1 from junior_conversation_embeddings embeddings
            where embeddings.conversation_id = tree.conversation_id
          )
          or ${exists(
            joinInboxItemOwner(
              executor
                .db()
                .select({ one: sql`1` })
                .from(juniorInboxItems)
                .$dynamic(),
            ).where(
              and(
                inboxItemOwnedByThread(sql`tree.conversation_id`),
                inboxItemIsPrivate(),
                or(
                  ne(juniorInboxItems.status, "open"),
                  not(inboxItemAddedByAnyAutomation()),
                ),
              ),
            ),
          )}
          or exists (
            select 1 from junior_conversations metadata
            where metadata.conversation_id = tree.conversation_id
              and (
                metadata.title is not null
                or metadata.channel_name is not null
                or metadata.actor_json is not null
              )
          )
        )
      )
  )`;
  const forkReadsTree = sql`exists (
    with recursive conversation_tree(conversation_id) as (
      select ${juniorThreads.conversationId}
      union all
      select child.conversation_id
      from junior_conversations child
      join conversation_tree parent on child.parent_conversation_id = parent.conversation_id
    )
    select 1
    from conversation_tree tree
    join junior_conversations fork on fork.forked_from_conversation_id = tree.conversation_id
    where exists (
      select 1 from junior_conversation_events events
      where events.conversation_id = fork.conversation_id
        and events.type = ${HISTORY_BASE_TYPE}
    )
  )`;
  const rows = await executor
    .db()
    .select({
      conversationId: juniorThreads.conversationId,
      visibility: juniorThreads.visibility,
    })
    .from(juniorThreads)
    .where(
      and(
        isNull(juniorThreads.parentConversationId),
        sql`${effectiveLastActivityAt} < ${cutoff}`,
        hasTreeWork,
        not(forkReadsTree),
      ),
    )
    .orderBy(asc(effectiveLastActivityAt), asc(juniorThreads.conversationId))
    .limit(Math.max(0, args.limit));
  return rows.map((row) => ({
    conversationId: row.conversationId,
    visibility: row.visibility,
  }));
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
          conversationId: juniorThreads.conversationId,
          parentConversationId: juniorThreads.parentConversationId,
        })
        .from(juniorThreads)
        .where(eq(juniorThreads.conversationId, args.rootConversationId));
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
              conversationId: juniorThreads.conversationId,
              parentConversationId: juniorThreads.parentConversationId,
              visibility: juniorThreads.visibility,
            })
            .from(juniorThreads)
            .where(eq(juniorThreads.conversationId, args.rootConversationId))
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
                conversationId: juniorThreads.conversationId,
                lastActivityAt: juniorThreads.lastActivityAt,
              })
              .from(juniorThreads)
              .where(inArray(juniorThreads.conversationId, ids));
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
            .where(inArray(juniorThreadEvents.conversationId, ids));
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
            reason: "Conversation purged",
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
            .where(inArray(juniorThreads.conversationId, ids));
          if (scrubMetadata) {
            await app.sql
              .db()
              .delete(juniorThreadBriefs)
              .where(inArray(juniorThreadBriefs.conversationId, ids));
            await app.sql
              .db()
              .delete(juniorThreadEmbeddings)
              .where(inArray(juniorThreadEmbeddings.conversationId, ids));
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
