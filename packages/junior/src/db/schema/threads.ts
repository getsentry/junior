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
import type { Location } from "@/threads/location";
import type { SessionSource } from "@/chat/source";
import type { AgentTurnUsage } from "@/usage";
import type { AgentConfig } from "@/threads/agent-config";
import type { ThreadPrivacy } from "@/chat/thread-privacy";
import type { StoredThreadStatus } from "@/threads/sql/stored-status";
import type {
  ThreadKind,
  ThreadSource,
  ThreadExecutionStatus,
} from "@/threads/store";

export const juniorThreads = pgTable(
  "junior_conversations",
  {
    conversationId: text("conversation_id").primaryKey(),
    schemaVersion: integer("schema_version").notNull().default(1),
    source: text("source").$type<ThreadSource>(),
    /*
     * TODO(dcramer): Remove source_json after resume reads the saved Turn
     * Source and all provider context readers use Conversation Location.
     */
    sessionSource: jsonb("source_json").$type<SessionSource>(),
    location: jsonb("location_json").$type<Location>(),
    /*
     * TODO(dcramer): Rename destination_id to location_id after all deployed
     * readers and writers use the singular Conversation Location contract.
     */
    destinationId: text("destination_id").references(
      () => juniorDestinations.id,
    ),
    /*
     * TODO(dcramer): Drop destination_json after every row uses location_id and
     * no supported worker writes the legacy JSON value.
     */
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
    summary: text("summary"),
    metadataThroughSeq: integer("metadata_through_seq"),
    createdAt: timestamptz("created_at").notNull(),
    lastActivityAt: timestamptz("last_activity_at").notNull(),
    lastMessageAt: timestamptz("last_message_at"),
    updatedAt: timestamptz("updated_at").notNull(),
    executionUpdatedAt: timestamptz("execution_updated_at"),
    executionStatus: text("execution_status")
      .$type<ThreadExecutionStatus>()
      .notNull(),
    runId: text("run_id"),
    lastCheckpointAt: timestamptz("last_checkpoint_at"),
    lastEnqueuedAt: timestamptz("last_enqueued_at"),
    parentConversationId: text("parent_conversation_id").references(
      (): AnyPgColumn => juniorThreads.conversationId,
    ),
    /*
     * TODO(dcramer): After every deployed writer sets `thread`, drop that
     * trigger and `root` from the checks below. After every writer sets kind,
     * rerun the `kind IS NULL` backfill, add NOT NULL, and drop the `kind is
     * null or` arm.
     */
    kind: text("kind").$type<ThreadKind>(),
    agentConfig: jsonb("agent_config_json").$type<AgentConfig>(),
    archivedAt: timestamptz("archived_at"),
    forkedFromConversationId: text("forked_from_conversation_id").references(
      (): AnyPgColumn => juniorThreads.conversationId,
      { onDelete: "set null" },
    ),
    // TODO: After no deployed writer sets it, drop the trigger and this column.
    quickQuestionAt: timestamptz("quick_question_at"),
    rootConversationId: text("root_conversation_id").references(
      (): AnyPgColumn => juniorThreads.conversationId,
    ),
    spaceId: text("space_id").references(() => juniorSpaces.id),
    visibility: text("visibility").$type<ThreadPrivacy>(),
    transcriptPurgedAt: timestamptz("transcript_purged_at"),
    stoppedAt: timestamptz("stopped_at"),
    automatedTurnLimitAt: timestamptz("automated_turn_limit_at"),
    deliveryPausedAt: timestamptz("delivery_paused_at"),
    status: text("status").$type<StoredThreadStatus>().default("idle"),
    durationMs: integer("duration_ms").notNull().default(0),
    usage: jsonb("usage_json").$type<AgentTurnUsage>(),
    executionDurationMs: integer("execution_duration_ms").notNull().default(0),
    executionUsage: jsonb("execution_usage_json").$type<AgentTurnUsage>(),
    metricRunId: text("metric_run_id"),
    detailVersion: integer("detail_version").notNull().default(0),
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
    index("junior_conversations_working_idx")
      .on(table.conversationId)
      .where(sql`${table.status} = 'working'`),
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
    index("junior_conversations_space_activity_idx")
      .on(table.spaceId, table.lastActivityAt.desc())
      .where(sql`${table.spaceId} is not null`),
    index("junior_conversations_forked_from_idx").on(
      table.forkedFromConversationId,
    ),
    index("junior_conversations_root_idx").on(table.rootConversationId),
    index("junior_conversations_root_lookup_idx").on(
      table.conversationId,
      table.rootConversationId,
    ),
    uniqueIndex("junior_conversations_space_root_idx")
      .on(table.spaceId)
      .where(sql`${table.spaceId} is not null`),
    index("junior_conversations_search_unindexed_idx")
      .on(table.conversationId)
      .where(sql`${table.lastSearchableSeq} > ${table.searchIndexedSeq}`),
    index("junior_conversations_search_idx").using(
      "gin",
      sql`to_tsvector('english', coalesce(${table.title}, '') || ' ' || coalesce(${table.summary}, ''))`,
    ),
  ],
);
