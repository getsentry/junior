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

// No runtime code reads legacy Briefs, but the table stays in the database
// for one release. A Brief holds Conversation content, so purge still
// deletes the Briefs of a purged non-public tree.
// TODO(dcramer): Delete with the migration that drops the table.
const juniorThreadBriefs = pgTable("junior_conversation_briefs", {
  conversationId: text("conversation_id").notNull(),
});

/** An expired root conversation selected for purge, with its resolved visibility. */
export interface ExpiredRoot {
  conversationId: string;
  /** Null is private. */
  visibility: ThreadPrivacy | null;
}

/** Outcome of purging one conversation tree. */
export interface PurgeTreeResult {
  /** Whether this transaction still found the root eligible for purge. */
  purged: boolean;
  /** Root plus descendant conversation rows stamped by the purge. */
  conversations: number;
}

interface ThreadTreeRow {
  conversationId: string;
  parentConversationId: string | null;
}

/** Discover a root and its current descendants via `parent_conversation_id`. */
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

// Whether a root fork outside these Conversations, such as a Quick question,
// still reads one of them through its History base.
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

/**
 * Select expired root conversations for purge, oldest activity first.
 *
 * Roots have no parent, so visibility is read directly from the root's own
 * destination; the private window applies to every non-`public` case. A row is
 * skipped once it is fully purged — no content rows survive and no non-public
 * scrub fields remain — so a bounded batch spends its budget on real work.
 */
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
  // A root fork, such as a Quick question, reads its source's history in
  // place, through its History base. Its source stays until each such fork
  // is purged.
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

/**
 * Purge one conversation tree in a single transaction: delete all message and
 * event rows for the given conversation and every descendant, stamp
 * `transcript_purged_at`, and — for non-public content — null the raw-payload
 * metadata (`title`, `channel_name`, legacy actor JSON) so purged private
 * conversations keep only safe metadata. Turns, Turn inputs and
 * deliveries, and the data that plugins keep for these conversations go
 * with the transcript.
 * Non-public content also loses its summary, Conversation embedding, legacy
 * Briefs, and the Inbox items that it added. The metadata rows themselves
 * survive. A tree that a root fork still reads is not purged.
 */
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
          // Parent links are immutable, and the root mutation lock prevents live
          // child creation after discovery. Take every event lock before row
          // locks, children in id order as a stop takes them, so no writer or
          // stop deadlocks with the purge.
          /* oxlint-disable no-await-in-loop -- Take event locks in id order so writers cannot deadlock. */
          const childIds = tree
            .slice(1)
            .map((conversation) => conversation.conversationId)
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
          // The root row lock keeps its visibility stable. Only a root stores
          // visibility, so a row that is not a root reads as private.
          const isPublic = root.visibility === "public";
          const resolvedScrubMetadata = args.scrubMetadataFromRootVisibility
            ? !isPublic
            : args.scrubMetadata;
          const ids = tree.map((conversation) => conversation.conversationId);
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
              ...currentActivity.map((conversation) =>
                conversation.lastActivityAt.getTime(),
              ),
            );
            if (effectiveLastActivityAt >= args.nowMs - windowMs) {
              return { purged: false, conversations: 0 };
            }
          }
          // A source goes only after the root forks that read it. The
          // event locks above keep a new one from forking it now.
          if (await forkReadsThreads(app.sql, ids)) {
            return { purged: false, conversations: 0 };
          }
          // The outbox rows go with their events.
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
          // No agent can act on an item after its Conversation is purged.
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
          // Clear the metadata before the embedding delete. The update locks
          // each Conversation row, so an embedding write that holds a share
          // lock commits first and is deleted below, and a later one finds
          // no metadata. See `writeThreadEmbeddings`.
          await app.sql
            .db()
            .update(juniorThreads)
            .set({
              transcriptPurgedAt: new Date(args.nowMs),
              // The next event starts again at seq 0.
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
            // A private Inbox item holds content from its Conversation. A
            // public item stays, because other Conversations can still link
            // to it. An item is as private as its owner's Destination is
            // now. An open item of an Automation also stays, because a later
            // run can still change it. A later purge deletes it after it
            // closes.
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
            // A question holds the content of its item, so it goes with it.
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
