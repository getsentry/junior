import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { juniorDestinations } from "./destinations";
import { juniorIdentities } from "./identities";
import { juniorSpaces } from "./spaces";
import { timestamptz } from "./timestamps";
import type { Destination } from "@sentry/junior-plugin-api";
import type { StoredSlackActor } from "@/chat/actor";
import type { Location } from "@/chat/conversations/location";
import type { SessionSource } from "@/chat/source";
import type { AgentTurnUsage } from "@/chat/usage";
import type { AgentConfig } from "@/chat/conversations/agent-config";
import type { ConversationPrivacy } from "@/chat/conversation-privacy";
import type { StoredConversationStatus } from "@/chat/conversations/sql/stored-status";
import type {
  ConversationKind,
  ConversationSource,
  ConversationExecutionStatus,
} from "@/chat/conversations/store";

export const juniorConversations = pgTable(
  "junior_conversations",
  {
    conversationId: text("conversation_id").primaryKey(),
    schemaVersion: integer("schema_version").notNull().default(1),
    source: text("source").$type<ConversationSource>(),
    /** Structured session Source locator; set-once on the conversation root. */
    // TODO(dcramer): Remove source_json after resume reads the saved Turn Source
    // and all provider context readers use Conversation Location.
    sessionSource: jsonb("source_json").$type<SessionSource>(),
    /** Complete Location associated with this Conversation. */
    location: jsonb("location_json").$type<Location>(),
    // TODO(dcramer): Rename destination_id to location_id after all deployed
    // readers and writers use the singular Conversation Location contract.
    destinationId: text("destination_id").references(
      () => juniorDestinations.id,
    ),
    // TODO(dcramer): Drop destination_json after every row uses location_id and
    // no supported worker writes the legacy JSON value.
    destination: jsonb("destination_json").$type<Destination>(),
    actorIdentityId: text("actor_identity_id").references(
      () => juniorIdentities.id,
    ),
    creatorIdentityId: text("creator_identity_id").references(
      () => juniorIdentities.id,
    ),
    credentialSubjectIdentityId: text(
      "credential_subject_identity_id",
    ).references(() => juniorIdentities.id),
    actor: jsonb("actor_json").$type<StoredSlackActor>(),
    channelName: text("channel_name"),
    title: text("title"),
    // Conversation metadata, refreshed in the background after each Turn.
    // Search, lists, details, unfurls, and the Conversation embedding read it.
    summary: text("summary"),
    // The last event that `summary` covers. A Turn whose terminal event is
    // at or before it has nothing new to add.
    metadataThroughSeq: integer("metadata_through_seq"),
    createdAt: timestamptz("created_at").notNull(),
    lastActivityAt: timestamptz("last_activity_at").notNull(),
    /**
     * The newest Message that a reader would notice (`refreshLastMessageAt`).
     * Null until the Conversation has one.
     */
    lastMessageAt: timestamptz("last_message_at"),
    updatedAt: timestamptz("updated_at").notNull(),
    executionUpdatedAt: timestamptz("execution_updated_at"),
    executionStatus: text("execution_status")
      .$type<ConversationExecutionStatus>()
      .notNull(),
    runId: text("run_id"),
    lastCheckpointAt: timestamptz("last_checkpoint_at"),
    lastEnqueuedAt: timestamptz("last_enqueued_at"),
    // Subagent runs are child conversations; top-level listings filter
    // parent_conversation_id IS NULL. Historical advisor children use this too.
    parentConversationId: text("parent_conversation_id").references(
      (): AnyPgColumn => juniorConversations.conversationId,
    ),
    // Set once at create. A `task` always has a parent, an `automation`, a
    // `lead`, or a `quick_question` never does, and a `thread` may have one.
    // The checks below enforce this. A writer of an older deploy leaves it
    // null, or writes the retired `root`, which the
    // `junior_conversations_kind_root_to_thread` trigger stores as `thread`.
    // TODO(dcramer): After every deployed writer sets `thread`, drop that
    // trigger and `root` from the checks below. After every writer sets
    // kind, rerun the `kind IS NULL` backfill, add NOT NULL, and drop the
    // `kind is null or` arm.
    kind: text("kind").$type<ConversationKind>(),
    // The agent settings that every Turn keeps, typed as `AgentConfig` for
    // every kind. Set once at create. Today only a spawn writes it, so a
    // non-null value marks a child agent; readers that list or stop child
    // agents read only these.
    agentConfig: jsonb("agent_config_json").$type<AgentConfig>(),
    // Archive applies to everyone, on a root or a child. A Conversation shows
    // only while it and every ancestor are unarchived.
    archivedAt: timestamptz("archived_at"),
    // Forks are independent roots. This edge supports source/fork lookup and
    // does not affect root ownership or child conversation traversal.
    forkedFromConversationId: text("forked_from_conversation_id").references(
      (): AnyPgColumn => juniorConversations.conversationId,
      { onDelete: "set null" },
    ),
    // Set on a Quick question for readers of an older deploy, which filter
    // on it. A writer of an older deploy sets only this, and the
    // `junior_conversations_quick_question_kind` trigger sets the kind.
    // TODO: After no deployed reader or writer uses it, drop the trigger and
    // this column.
    quickQuestionAt: timestamptz("quick_question_at"),
    // Roots reference themselves; descendants reference the root whose actor
    // and destination own their privacy boundary. A Space's root is the root
    // of every Conversation in its Space.
    rootConversationId: text("root_conversation_id").references(
      (): AnyPgColumn => juniorConversations.conversationId,
    ),
    // The Space of a Space's root, of any kind. Only that root stores it:
    // every other Conversation in the Space has it as its root and reads it
    // from there (`rootSpaceIdSql`), so they can never disagree with it.
    spaceId: text("space_id").references(() => juniorSpaces.id),
    // Who may read the Conversation (policies/conversation-access.md).
    // Public: anyone. Private: only its root's Participants. Every row of a
    // tree has the same value: a child copies its root's when it is created,
    // and it never changes after that. A root takes the first known
    // visibility of its Destination or Space. Null
    // reads as private: no known visibility yet, or a writer of an older
    // deploy left it null.
    visibility: text("visibility").$type<ConversationPrivacy>(),
    transcriptPurgedAt: timestamptz("transcript_purged_at"),
    /**
     * Set while the Conversation is stopped. Its Watch Events are then saved
     * as Messages that start no Turn. A person's later input, or new work
     * from its parent, clears it.
     */
    stoppedAt: timestamptz("stopped_at"),
    /**
     * Set while the Conversation holds automated input at the automated-turn
     * limit. Its Watch Events are then saved as Messages that start no Turn,
     * and it reads `needs_input`. A person's later input, or new work from
     * its parent, clears it. Its child agents keep running.
     */
    automatedTurnLimitAt: timestamptz("automated_turn_limit_at"),
    /**
     * Set while a root's Event Turn replies stay out of its Location. Junior
     * still stores them. A person's next mention in the Location clears it.
     */
    deliveryPausedAt: timestamptz("delivery_paused_at"),
    // The Conversation status (`design/conversation-status.md`), written
    // only by `setConversationStatus`.
    status: text("status").$type<StoredConversationStatus>().default("idle"),
    durationMs: integer("duration_ms").notNull().default(0),
    usage: jsonb("usage_json").$type<AgentTurnUsage>(),
    executionDurationMs: integer("execution_duration_ms").notNull().default(0),
    executionUsage: jsonb("execution_usage_json").$type<AgentTurnUsage>(),
    metricRunId: text("metric_run_id"),
    // Bumped by every write that changes this Conversation's detail report.
    // Detail reads compare it before they build the report. The
    // `junior/touch-conversation-detail` lint rule enforces the bump.
    detailVersion: integer("detail_version").notNull().default(0),
    // Event search watermark: the newest searchable event seq, and the seq
    // through which every searchable event is indexed. The migration gives
    // older rows -2, so their history before it is not indexed. See
    // `conversation-events/search-watermark.ts`.
    lastSearchableSeq: integer("last_searchable_seq"),
    searchIndexedSeq: integer("search_indexed_seq").notNull().default(-1),
  },
  (table) => [
    check(
      "junior_conversations_kind_check",
      sql`${table.kind} in ('root', 'thread', 'automation', 'lead', 'task', 'quick_question')`,
    ),
    check(
      "junior_conversations_kind_parent_check",
      sql`${table.kind} is null or ${table.kind} in ('root', 'thread') or ((${table.kind} in ('automation', 'lead', 'quick_question')) = (${table.parentConversationId} is null))`,
    ),
    check(
      "junior_conversations_space_root_check",
      sql`${table.spaceId} is null or ${table.parentConversationId} is null`,
    ),
    check(
      "junior_conversations_visibility_check",
      sql`${table.visibility} is null or ${table.visibility} in ('public', 'private')`,
    ),
    index("junior_conversations_last_activity_idx").on(
      table.lastActivityAt.desc(),
      table.conversationId,
    ),
    // Roots in feed order. A person's feed walks it and checks each root's
    // participant row, so it stops at the page without reading child rows.
    // `nullsFirst` matches a plain `desc` sort.
    index("junior_conversations_root_activity_idx")
      .on(table.lastActivityAt.desc().nullsFirst(), table.conversationId)
      .where(sql`${table.parentConversationId} is null`),
    index("junior_conversations_active_idx")
      .using(
        "btree",
        sql`coalesce(${table.executionUpdatedAt}, ${table.updatedAt})`,
        table.conversationId,
      )
      .where(sql`${table.executionStatus} <> 'idle'`),
    // The heartbeat reads `working` rows to settle the ones with no work.
    index("junior_conversations_working_idx")
      .on(table.conversationId)
      .where(sql`${table.status} = 'working'`),
    // The feed's Needs you rows: the roots whose roll-up asks for a person
    // (`rollUpNeedsPerson`).
    index("junior_conversations_needs_person_idx")
      .on(table.rootConversationId)
      .where(sql`${table.status} in ('needs_input', 'failed')`),
    index("junior_conversations_destination_activity_idx").on(
      table.destinationId,
      table.lastActivityAt.desc(),
    ),
    index("junior_conversations_actor_activity_idx").on(
      table.actorIdentityId,
      table.lastActivityAt.desc(),
    ),
    index("junior_conversations_parent_idx").on(table.parentConversationId),
    // The Conversation list of one Space, by activity.
    index("junior_conversations_space_activity_idx")
      .on(table.spaceId, table.lastActivityAt.desc())
      .where(sql`${table.spaceId} is not null`),
    index("junior_conversations_forked_from_idx").on(
      table.forkedFromConversationId,
    ),
    index("junior_conversations_root_idx").on(table.rootConversationId),
    // Maps a Conversation to its root with an index-only scan, so time-bounded
    // reads such as People activity do not read every wide row of this table.
    index("junior_conversations_root_lookup_idx").on(
      table.conversationId,
      table.rootConversationId,
    ),
    // One root per Space. Only a root stores its Space.
    uniqueIndex("junior_conversations_space_root_idx")
      .on(table.spaceId)
      .where(sql`${table.spaceId} is not null`),
    // Conversations with searchable events that the event search index
    // does not have yet.
    index("junior_conversations_search_unindexed_idx")
      .on(table.conversationId)
      .where(sql`${table.lastSearchableSeq} > ${table.searchIndexedSeq}`),
    // Search reads this exact expression: `conversationSearchVector`.
    index("junior_conversations_search_idx").using(
      "gin",
      sql`to_tsvector('english', coalesce(${table.title}, '') || ' ' || coalesce(${table.summary}, ''))`,
    ),
  ],
);
