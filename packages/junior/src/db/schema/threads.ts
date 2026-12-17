import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { legacyThreadKeysJsonb } from "./legacy-thread-keys-jsonb";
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
  "junior_threads",
  {
    threadId: text("thread_id").primaryKey(),
    schemaVersion: integer("schema_version").notNull().default(1),
    source: text("source").$type<ThreadSource>(),
    /*
     * TODO(dcramer): Remove source_json after resume reads the saved Turn
     * Source and all provider context readers use Thread Location.
     */
    sessionSource: legacyThreadKeysJsonb("source_json").$type<SessionSource>(),
    location: legacyThreadKeysJsonb("location_json").$type<Location>(),
    /*
     * TODO(dcramer): Rename destination_id to location_id after all deployed
     * readers and writers use the singular Thread Location contract.
     */
    destinationId: text("destination_id").references(
      () => juniorDestinations.id,
    ),
    /*
     * TODO(dcramer): Drop destination_json after every row uses location_id and
     * no supported worker writes the legacy JSON value.
     */
    destination: legacyThreadKeysJsonb("destination_json").$type<Destination>(),
    actorIdentityId: text("actor_identity_id").references(
      () => juniorIdentities.id,
    ),
    creatorIdentityId: text("creator_identity_id").references(
      () => juniorIdentities.id,
    ),
    credentialSubjectIdentityId: text(
      "credential_subject_identity_id",
    ).references(() => juniorIdentities.id),
    actor: legacyThreadKeysJsonb("actor_json").$type<StoredSlackActor>(),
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
    parentThreadId: text("parent_thread_id").references(
      (): AnyPgColumn => juniorThreads.threadId,
    ),
    /*
     * TODO(dcramer): After every deployed writer sets `thread`, drop that
     * trigger and `root` from the checks below. After every writer sets kind,
     * rerun the `kind IS NULL` backfill, add NOT NULL, and drop the `kind is
     * null or` arm.
     */
    kind: text("kind").$type<ThreadKind>(),
    agentConfig:
      legacyThreadKeysJsonb("agent_config_json").$type<AgentConfig>(),
    archivedAt: timestamptz("archived_at"),
    forkedFromThreadId: text("forked_from_thread_id").references(
      (): AnyPgColumn => juniorThreads.threadId,
      { onDelete: "set null" },
    ),
    // TODO: After no deployed writer sets it, drop the trigger and this column.
    quickQuestionAt: timestamptz("quick_question_at"),
    rootThreadId: text("root_thread_id").references(
      (): AnyPgColumn => juniorThreads.threadId,
    ),
    spaceId: text("space_id").references(() => juniorSpaces.id),
    visibility: text("visibility").$type<ThreadPrivacy>(),
    transcriptPurgedAt: timestamptz("transcript_purged_at"),
    stoppedAt: timestamptz("stopped_at"),
    automatedTurnLimitAt: timestamptz("automated_turn_limit_at"),
    deliveryPausedAt: timestamptz("delivery_paused_at"),
    status: text("status").$type<StoredThreadStatus>().default("idle"),
    durationMs: integer("duration_ms").notNull().default(0),
    usage: legacyThreadKeysJsonb("usage_json").$type<AgentTurnUsage>(),
    executionDurationMs: integer("execution_duration_ms").notNull().default(0),
    executionUsage: legacyThreadKeysJsonb(
      "execution_usage_json",
    ).$type<AgentTurnUsage>(),
    metricRunId: text("metric_run_id"),
    detailVersion: integer("detail_version").notNull().default(0),
    lastSearchableSeq: integer("last_searchable_seq"),
    searchIndexedSeq: integer("search_indexed_seq").notNull().default(-1),
    lastEventSeq: integer("last_event_seq"),
    firstEventAt: timestamptz("first_event_at"),
  },
  (table) => [
    check(
      "junior_threads_kind_check",
      sql`${table.kind} in ('root', 'thread', 'automation', 'lead', 'task', 'quick_question')`,
    ),
    check(
      "junior_threads_kind_parent_check",
      sql`${table.kind} is null or ${table.kind} in ('root', 'thread') or ((${table.kind} in ('automation', 'lead', 'quick_question')) = (${table.parentThreadId} is null))`,
    ),
    check(
      "junior_threads_space_root_check",
      sql`${table.spaceId} is null or ${table.parentThreadId} is null`,
    ),
    check(
      "junior_threads_visibility_check",
      sql`${table.visibility} is null or ${table.visibility} in ('public', 'private')`,
    ),
    index("junior_threads_last_activity_idx").on(
      table.lastActivityAt.desc(),
      table.threadId,
    ),
    index("junior_threads_root_activity_idx")
      .on(table.lastActivityAt.desc().nullsFirst(), table.threadId)
      .where(sql`${table.parentThreadId} is null`),
    index("junior_threads_active_idx")
      .using(
        "btree",
        sql`coalesce(${table.executionUpdatedAt}, ${table.updatedAt})`,
        table.threadId,
      )
      .where(sql`${table.executionStatus} <> 'idle'`),
    index("junior_threads_working_idx")
      .on(table.threadId)
      .where(sql`${table.status} = 'working'`),
    index("junior_threads_needs_person_idx")
      .on(table.rootThreadId)
      .where(sql`${table.status} in ('needs_input', 'failed')`),
    index("junior_threads_destination_activity_idx").on(
      table.destinationId,
      table.lastActivityAt.desc(),
    ),
    index("junior_threads_actor_activity_idx").on(
      table.actorIdentityId,
      table.lastActivityAt.desc(),
    ),
    index("junior_threads_parent_idx").on(table.parentThreadId),
    index("junior_threads_space_activity_idx")
      .on(table.spaceId, table.lastActivityAt.desc())
      .where(sql`${table.spaceId} is not null`),
    index("junior_threads_forked_from_idx").on(table.forkedFromThreadId),
    index("junior_threads_root_idx").on(table.rootThreadId),
    index("junior_threads_root_lookup_idx").on(
      table.threadId,
      table.rootThreadId,
    ),
    uniqueIndex("junior_threads_space_root_idx")
      .on(table.spaceId)
      .where(sql`${table.spaceId} is not null`),
    index("junior_threads_search_unindexed_idx")
      .on(table.threadId)
      .where(sql`${table.lastSearchableSeq} > ${table.searchIndexedSeq}`),
    index("junior_threads_search_idx").using(
      "gin",
      sql`to_tsvector('english', coalesce(${table.title}, '') || ' ' || coalesce(${table.summary}, ''))`,
    ),
  ],
);
