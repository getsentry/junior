-- The Conversation tables and their `*conversation_id` columns take the
-- Thread name. Postgres keeps index, check, and trigger expressions pointed
-- at the renamed columns, so nothing is rebuilt. Releases up to 0.346.0 still
-- use the old names, and the views at the end serve their reads, upserts,
-- updates, and deletes. Drop the views once no running release uses them.
-- squawk-ignore-file renaming-table,renaming-column,renaming-object -- the views below serve releases up to 0.346.0
ALTER TABLE "junior_inbox_item_conversations" RENAME TO "junior_inbox_item_threads";--> statement-breakpoint
ALTER TABLE "junior_conversation_annotations" RENAME TO "junior_thread_annotations";--> statement-breakpoint
ALTER TABLE "junior_conversation_bindings" RENAME TO "junior_thread_bindings";--> statement-breakpoint
ALTER TABLE "junior_conversation_embeddings" RENAME TO "junior_thread_embeddings";--> statement-breakpoint
ALTER TABLE "junior_conversation_event_embeddings" RENAME TO "junior_thread_event_embeddings";--> statement-breakpoint
ALTER TABLE "junior_conversation_event_lexemes" RENAME TO "junior_thread_event_lexemes";--> statement-breakpoint
ALTER TABLE "junior_conversation_events" RENAME TO "junior_thread_events";--> statement-breakpoint
ALTER TABLE "junior_conversation_metrics" RENAME TO "junior_thread_metrics";--> statement-breakpoint
ALTER TABLE "junior_conversation_participants" RENAME TO "junior_thread_participants";--> statement-breakpoint
ALTER TABLE "junior_conversation_read_positions" RENAME TO "junior_thread_read_positions";--> statement-breakpoint
ALTER TABLE "junior_conversations" RENAME TO "junior_threads";--> statement-breakpoint
ALTER TABLE "junior_inbox_item_threads" RENAME COLUMN "conversation_id" TO "thread_id";--> statement-breakpoint
ALTER TABLE "junior_thread_annotations" RENAME COLUMN "conversation_id" TO "thread_id";--> statement-breakpoint
ALTER TABLE "junior_thread_bindings" RENAME COLUMN "conversation_id" TO "thread_id";--> statement-breakpoint
ALTER TABLE "junior_thread_bindings" RENAME COLUMN "provider_conversation_id" TO "provider_thread_id";--> statement-breakpoint
ALTER TABLE "junior_thread_embeddings" RENAME COLUMN "conversation_id" TO "thread_id";--> statement-breakpoint
ALTER TABLE "junior_thread_event_embeddings" RENAME COLUMN "conversation_id" TO "thread_id";--> statement-breakpoint
ALTER TABLE "junior_thread_event_lexemes" RENAME COLUMN "conversation_id" TO "thread_id";--> statement-breakpoint
ALTER TABLE "junior_thread_events" RENAME COLUMN "conversation_id" TO "thread_id";--> statement-breakpoint
ALTER TABLE "junior_thread_metrics" RENAME COLUMN "conversation_id" TO "thread_id";--> statement-breakpoint
ALTER TABLE "junior_thread_participants" RENAME COLUMN "root_conversation_id" TO "root_thread_id";--> statement-breakpoint
ALTER TABLE "junior_thread_read_positions" RENAME COLUMN "conversation_id" TO "thread_id";--> statement-breakpoint
ALTER TABLE "junior_threads" RENAME COLUMN "conversation_id" TO "thread_id";--> statement-breakpoint
ALTER TABLE "junior_threads" RENAME COLUMN "parent_conversation_id" TO "parent_thread_id";--> statement-breakpoint
ALTER TABLE "junior_threads" RENAME COLUMN "forked_from_conversation_id" TO "forked_from_thread_id";--> statement-breakpoint
ALTER TABLE "junior_threads" RENAME COLUMN "root_conversation_id" TO "root_thread_id";--> statement-breakpoint
ALTER TABLE "junior_thread_embeddings" RENAME CONSTRAINT "junior_conversation_embeddings_dimensions_check" TO "junior_thread_embeddings_dimensions_check";--> statement-breakpoint
ALTER TABLE "junior_thread_event_embeddings" RENAME CONSTRAINT "junior_conversation_event_embeddings_dimensions_check" TO "junior_thread_event_embeddings_dimensions_check";--> statement-breakpoint
ALTER TABLE "junior_threads" RENAME CONSTRAINT "junior_conversations_kind_check" TO "junior_threads_kind_check";--> statement-breakpoint
ALTER TABLE "junior_threads" RENAME CONSTRAINT "junior_conversations_kind_parent_check" TO "junior_threads_kind_parent_check";--> statement-breakpoint
ALTER TABLE "junior_threads" RENAME CONSTRAINT "junior_conversations_space_root_check" TO "junior_threads_space_root_check";--> statement-breakpoint
ALTER TABLE "junior_threads" RENAME CONSTRAINT "junior_conversations_visibility_check" TO "junior_threads_visibility_check";--> statement-breakpoint
ALTER INDEX "junior_inbox_item_conversations_conversation_idx" RENAME TO "junior_inbox_item_threads_thread_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_annotations_subject_idx" RENAME TO "junior_thread_annotations_subject_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_annotations_object_id_idx" RENAME TO "junior_thread_annotations_object_id_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_bindings_conversation_idx" RENAME TO "junior_thread_bindings_thread_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_event_embeddings_model_idx" RENAME TO "junior_thread_event_embeddings_model_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_event_lexemes_lexemes_idx" RENAME TO "junior_thread_event_lexemes_lexemes_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_event_lexemes_text_idx" RENAME TO "junior_thread_event_lexemes_text_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_events_history_version_idx" RENAME TO "junior_thread_events_history_version_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_events_type_idx" RENAME TO "junior_thread_events_type_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_events_plugin_report_idx" RENAME TO "junior_thread_events_plugin_report_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_events_guardian_review_time_idx" RENAME TO "junior_thread_events_guardian_review_time_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_events_authorization_request_idx" RENAME TO "junior_thread_events_authorization_request_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_events_plugin_conversation_idx" RENAME TO "junior_thread_events_plugin_thread_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_events_tool_start_idx" RENAME TO "junior_thread_events_tool_start_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_events_actor_identity_idx" RENAME TO "junior_thread_events_actor_identity_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_events_turn_idx" RENAME TO "junior_thread_events_turn_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_events_author_idx" RENAME TO "junior_thread_events_author_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_events_message_role_idx" RENAME TO "junior_thread_events_message_role_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_events_message_role_seq_idx" RENAME TO "junior_thread_events_message_role_seq_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_events_message_search_idx" RENAME TO "junior_thread_events_message_search_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_events_idempotency_idx" RENAME TO "junior_thread_events_idempotency_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_metrics_actor_identity_occurred_at_idx" RENAME TO "junior_thread_metrics_actor_identity_occurred_at_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_metrics_actor_metric_occurred_at_idx" RENAME TO "junior_thread_metrics_actor_metric_occurred_at_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_metrics_occurred_at_metric_idx" RENAME TO "junior_thread_metrics_occurred_at_metric_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_metrics_turn_metric_occurred_at_idx" RENAME TO "junior_thread_metrics_turn_metric_occurred_at_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_participants_user_activity_idx" RENAME TO "junior_thread_participants_user_activity_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_participants_root_idx" RENAME TO "junior_thread_participants_root_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_participants_auto_archive_idx" RENAME TO "junior_thread_participants_auto_archive_idx";--> statement-breakpoint
ALTER INDEX "junior_conversation_participants_unsubscribed_idx" RENAME TO "junior_thread_participants_unsubscribed_idx";--> statement-breakpoint
ALTER INDEX "junior_conversations_last_activity_idx" RENAME TO "junior_threads_last_activity_idx";--> statement-breakpoint
ALTER INDEX "junior_conversations_root_activity_idx" RENAME TO "junior_threads_root_activity_idx";--> statement-breakpoint
ALTER INDEX "junior_conversations_active_idx" RENAME TO "junior_threads_active_idx";--> statement-breakpoint
ALTER INDEX "junior_conversations_working_idx" RENAME TO "junior_threads_working_idx";--> statement-breakpoint
ALTER INDEX "junior_conversations_needs_person_idx" RENAME TO "junior_threads_needs_person_idx";--> statement-breakpoint
ALTER INDEX "junior_conversations_destination_activity_idx" RENAME TO "junior_threads_destination_activity_idx";--> statement-breakpoint
ALTER INDEX "junior_conversations_actor_activity_idx" RENAME TO "junior_threads_actor_activity_idx";--> statement-breakpoint
ALTER INDEX "junior_conversations_parent_idx" RENAME TO "junior_threads_parent_idx";--> statement-breakpoint
ALTER INDEX "junior_conversations_space_activity_idx" RENAME TO "junior_threads_space_activity_idx";--> statement-breakpoint
ALTER INDEX "junior_conversations_forked_from_idx" RENAME TO "junior_threads_forked_from_idx";--> statement-breakpoint
ALTER INDEX "junior_conversations_root_idx" RENAME TO "junior_threads_root_idx";--> statement-breakpoint
ALTER INDEX "junior_conversations_root_lookup_idx" RENAME TO "junior_threads_root_lookup_idx";--> statement-breakpoint
ALTER INDEX "junior_conversations_space_root_idx" RENAME TO "junior_threads_space_root_idx";--> statement-breakpoint
ALTER INDEX "junior_conversations_search_unindexed_idx" RENAME TO "junior_threads_search_unindexed_idx";--> statement-breakpoint
ALTER INDEX "junior_conversations_search_idx" RENAME TO "junior_threads_search_idx";--> statement-breakpoint
ALTER TABLE "junior_thread_annotations" RENAME CONSTRAINT "junior_conversation_annotations_conversation_id_fk" TO "junior_thread_annotations_thread_id_fk";--> statement-breakpoint
ALTER TABLE "junior_thread_embeddings" RENAME CONSTRAINT "junior_conversation_embeddings_conversation_fk" TO "junior_thread_embeddings_thread_fk";--> statement-breakpoint
ALTER TABLE "junior_thread_event_embeddings" RENAME CONSTRAINT "junior_conversation_event_embeddings_event_fk" TO "junior_thread_event_embeddings_event_fk";--> statement-breakpoint
ALTER TABLE "junior_thread_event_lexemes" RENAME CONSTRAINT "junior_conversation_event_lexemes_event_fk" TO "junior_thread_event_lexemes_event_fk";--> statement-breakpoint
ALTER TABLE "junior_thread_events" RENAME CONSTRAINT "junior_conversation_events_conversation_id_junior_conversations" TO "junior_thread_events_thread_id_fk";--> statement-breakpoint
ALTER TABLE "junior_thread_metrics" RENAME CONSTRAINT "junior_conversation_metrics_conversation_id_junior_conversation" TO "junior_thread_metrics_thread_id_fk";--> statement-breakpoint
ALTER TABLE "junior_thread_annotations" RENAME CONSTRAINT "junior_conversation_annotations_pk" TO "junior_thread_annotations_pk";--> statement-breakpoint
ALTER TABLE "junior_thread_bindings" RENAME CONSTRAINT "junior_conversation_bindings_provider_conversation_pk" TO "junior_thread_bindings_provider_thread_pk";--> statement-breakpoint
ALTER TABLE "junior_thread_event_embeddings" RENAME CONSTRAINT "junior_conversation_event_embeddings_pk" TO "junior_thread_event_embeddings_pk";--> statement-breakpoint
ALTER TABLE "junior_thread_event_lexemes" RENAME CONSTRAINT "junior_conversation_event_lexemes_pk" TO "junior_thread_event_lexemes_pk";--> statement-breakpoint
ALTER TABLE "junior_thread_events" RENAME CONSTRAINT "junior_conversation_events_conversation_id_seq_pk" TO "junior_thread_events_thread_id_seq_pk";--> statement-breakpoint
ALTER TABLE "junior_thread_metrics" RENAME CONSTRAINT "junior_conversation_metrics_conversation_id_run_id_metric_pk" TO "junior_thread_metrics_thread_id_run_id_metric_pk";--> statement-breakpoint
ALTER TABLE "junior_thread_participants" RENAME CONSTRAINT "junior_conversation_participants_user_root_pk" TO "junior_thread_participants_user_root_pk";--> statement-breakpoint
ALTER TABLE "junior_thread_read_positions" RENAME CONSTRAINT "junior_conversation_read_positions_user_conversation_pk" TO "junior_thread_read_positions_user_thread_pk";--> statement-breakpoint
ALTER TRIGGER "junior_conversations_kind_root_to_thread" ON "junior_threads" RENAME TO "junior_threads_kind_root_to_thread";--> statement-breakpoint
ALTER FUNCTION "junior_conversations_kind_root_to_thread"() RENAME TO "junior_threads_kind_root_to_thread";--> statement-breakpoint
ALTER TRIGGER "junior_conversations_quick_question_kind" ON "junior_threads" RENAME TO "junior_threads_quick_question_kind";--> statement-breakpoint
ALTER FUNCTION "junior_conversations_quick_question_kind"() RENAME TO "junior_threads_quick_question_kind";--> statement-breakpoint
ALTER TRIGGER "junior_conversation_annotations_legacy_subject" ON "junior_thread_annotations" RENAME TO "junior_thread_annotations_legacy_subject";--> statement-breakpoint
ALTER FUNCTION "junior_conversation_annotations_legacy_subject"() RENAME TO "junior_thread_annotations_legacy_subject";--> statement-breakpoint
ALTER TRIGGER "junior_conversation_annotations_stored_fields" ON "junior_thread_annotations" RENAME TO "junior_thread_annotations_stored_fields";--> statement-breakpoint
ALTER FUNCTION "junior_conversation_annotations_stored_fields"() RENAME TO "junior_thread_annotations_stored_fields";--> statement-breakpoint
-- The inbox item trigger of releases up to 0.346.0 reads the Thread tree.
CREATE OR REPLACE FUNCTION public.junior_inbox_items_legacy_write()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  question record;
BEGIN
  IF TG_OP = 'INSERT' AND NEW."dedupe_key" IS NULL THEN
    NEW."owner_kind" := coalesce(NEW."owner_kind", nullif(current_setting('junior.inbox_item_owner_kind', true), ''));
    NEW."owner_id" := coalesce(NEW."owner_id", nullif(current_setting('junior.inbox_item_owner_id', true), ''));
    IF NEW."owner_kind" IS NULL OR NEW."owner_id" IS NULL THEN
      RAISE EXCEPTION 'Inbox item % has no owner to write', NEW."id";
    END IF;
    NEW."dedupe_key" := CASE
        WHEN NEW."subject_kind" IN ('automation', 'reply', 'todo') THEN NEW."subject_kind" || ':' || NEW."subject_id"
        WHEN NEW."subject_kind" = 'question' THEN NEW."subject_id"
        ELSE 'plugin:' || NEW."subject_kind" || ':' || NEW."subject_id"
      END;
    NEW."visibility" := CASE
        WHEN NEW."subject_kind" = 'todo' THEN 'private'
        WHEN NEW."owner_kind" = 'automation' THEN (SELECT d."visibility" FROM "junior_automations" a JOIN "junior_destinations" d ON d."provider" = 'slack' AND d."provider_tenant_id" = a."team_id" AND d."provider_destination_id" = a."channel_id" WHERE a."id" = NEW."owner_id")
        ELSE (SELECT CASE WHEN r."visibility" = 'public' THEN d."visibility" END FROM "junior_threads" o JOIN "junior_threads" r ON r."thread_id" = o."root_thread_id" JOIN "junior_destinations" d ON d."id" = r."destination_id" WHERE o."thread_id" = NEW."owner_id")
      END;
    IF NEW."visibility" IS DISTINCT FROM 'public' THEN
      NEW."visibility" := 'private';
    END IF;
  END IF;
  IF NEW."subject_kind" = 'question'
    AND (NEW."body" IS NULL OR (NEW."kind" = 'action' AND NEW."request" IS NULL))
  THEN
    SELECT q."body", q."request" INTO question FROM "junior_questions" q WHERE q."id" = NEW."subject_id";
    NEW."body" := coalesce(NEW."body", question."body", '');
    IF NEW."kind" = 'action' AND NEW."request" IS NULL THEN
      -- The release before this one reads `evidence`, not `related`.
      NEW."request" := CASE
          WHEN question."request" ? 'related' THEN (question."request" - 'related') || jsonb_build_object('evidence', question."request" -> 'related')
          ELSE coalesce(question."request", '{}'::jsonb)
        END;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;--> statement-breakpoint
-- A single-table view is auto-updatable, and ON CONFLICT on it reaches the
-- table's unique indexes.
CREATE VIEW "junior_conversations" AS SELECT
  "thread_id" AS "conversation_id",
  "schema_version",
  "source",
  "destination_id",
  "destination_json",
  "actor_identity_id",
  "creator_identity_id",
  "credential_subject_identity_id",
  "actor_json",
  "channel_name",
  "title",
  "created_at",
  "last_activity_at",
  "updated_at",
  "execution_updated_at",
  "execution_status",
  "run_id",
  "last_checkpoint_at",
  "last_enqueued_at",
  "parent_thread_id" AS "parent_conversation_id",
  "transcript_purged_at",
  "duration_ms",
  "usage_json",
  "execution_duration_ms",
  "execution_usage_json",
  "metric_run_id",
  "archived_at",
  "root_thread_id" AS "root_conversation_id",
  "source_json",
  "location_json",
  "forked_from_thread_id" AS "forked_from_conversation_id",
  "stopped_at",
  "quick_question_at",
  "detail_version",
  "kind",
  "delivery_paused_at",
  "last_message_at",
  "agent_config_json",
  "summary",
  "metadata_through_seq",
  "space_id",
  "visibility",
  "status",
  "automated_turn_limit_at",
  "last_searchable_seq",
  "search_indexed_seq"
FROM "junior_threads";--> statement-breakpoint
CREATE VIEW "junior_conversation_events" AS SELECT
  "thread_id" AS "conversation_id",
  "seq",
  "history_version",
  "type",
  "payload",
  "created_at",
  "schema_version",
  "idempotency_key",
  "actor_identity_id",
  "turn_id"
FROM "junior_thread_events";--> statement-breakpoint
CREATE VIEW "junior_conversation_annotations" AS SELECT
  "thread_id" AS "conversation_id",
  "plugin",
  "kind",
  "key",
  "annotation_json",
  "created_at",
  "updated_at",
  "subject_kind",
  "subject_id",
  "action",
  "title",
  "url"
FROM "junior_thread_annotations";--> statement-breakpoint
CREATE VIEW "junior_conversation_bindings" AS SELECT
  "thread_id" AS "conversation_id",
  "provider",
  "provider_tenant_id",
  "provider_destination_id",
  "provider_thread_id" AS "provider_conversation_id",
  "created_at"
FROM "junior_thread_bindings";--> statement-breakpoint
CREATE VIEW "junior_conversation_participants" AS SELECT
  "user_id",
  "root_thread_id" AS "root_conversation_id",
  "last_message_at",
  "pinned_at",
  "auto_archive",
  "pin_position",
  "unsubscribed_at"
FROM "junior_thread_participants";--> statement-breakpoint
CREATE VIEW "junior_conversation_metrics" AS SELECT
  "thread_id" AS "conversation_id",
  "run_id",
  "metric",
  "value",
  "occurred_at",
  "updated_at",
  "actor_identity_id"
FROM "junior_thread_metrics";--> statement-breakpoint
CREATE VIEW "junior_conversation_read_positions" AS SELECT
  "user_id",
  "thread_id" AS "conversation_id",
  "last_read_seq",
  "updated_at"
FROM "junior_thread_read_positions";--> statement-breakpoint
CREATE VIEW "junior_conversation_embeddings" AS SELECT
  "thread_id" AS "conversation_id",
  "brief_version",
  "provider",
  "model",
  "dimensions",
  "embedding",
  "created_at",
  "through_seq"
FROM "junior_thread_embeddings";--> statement-breakpoint
CREATE VIEW "junior_conversation_event_embeddings" AS SELECT
  "thread_id" AS "conversation_id",
  "seq",
  "provider",
  "model",
  "dimensions",
  "embedding",
  "created_at"
FROM "junior_thread_event_embeddings";--> statement-breakpoint
CREATE VIEW "junior_conversation_event_lexemes" AS SELECT
  "thread_id" AS "conversation_id",
  "seq",
  "lexemes",
  "created_at"
FROM "junior_thread_event_lexemes";--> statement-breakpoint
CREATE VIEW "junior_inbox_item_conversations" AS SELECT
  "item_id",
  "thread_id" AS "conversation_id"
FROM "junior_inbox_item_threads";
