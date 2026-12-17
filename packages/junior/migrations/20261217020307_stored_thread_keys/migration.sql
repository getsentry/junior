CREATE OR REPLACE FUNCTION pg_temp.junior_thread_keys(input jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF jsonb_typeof(input) = 'array' THEN
    RETURN (
      SELECT coalesce(jsonb_agg(pg_temp.junior_thread_keys(item.value) ORDER BY item.position), '[]'::jsonb)
      FROM jsonb_array_elements(input) WITH ORDINALITY AS item(value, position)
    );
  END IF;
  IF jsonb_typeof(input) <> 'object' THEN
    RETURN input;
  END IF;
  RETURN (
    SELECT coalesce(jsonb_object_agg(entry.thread_key, pg_temp.junior_thread_keys(entry.value)), '{}'::jsonb)
    FROM (
      SELECT
        member.key,
        member.value,
        regexp_replace(regexp_replace(member.key, 'conversationId(s?)$', 'threadId\1'), 'ConversationId(s?)$', 'ThreadId\1') AS thread_key
      FROM jsonb_each(input) AS member(key, value)
    ) AS entry
    WHERE entry.thread_key = entry.key OR NOT input ? entry.thread_key
  );
END;
$$;
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_artifact_versions"
SET "manifest" = pg_temp.junior_thread_keys("manifest")
WHERE "manifest"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_artifact_previews"
SET "draft_build_manifest" = pg_temp.junior_thread_keys("draft_build_manifest")
WHERE "draft_build_manifest"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_automation_versions"
SET "edited_by" = pg_temp.junior_thread_keys("edited_by")
WHERE "edited_by"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_automation_versions"
SET "definition" = pg_temp.junior_thread_keys("definition")
WHERE "definition"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_automations"
SET "record" = pg_temp.junior_thread_keys("record")
WHERE "record"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_destinations"
SET "metadata_json" = pg_temp.junior_thread_keys("metadata_json")
WHERE "metadata_json"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_identities"
SET "metadata_json" = pg_temp.junior_thread_keys("metadata_json")
WHERE "metadata_json"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_inbox_items"
SET "request" = pg_temp.junior_thread_keys("request")
WHERE "request"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_inbox_items"
SET "answer" = pg_temp.junior_thread_keys("answer")
WHERE "answer"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_inbox_snoozes"
SET "wake_reason" = pg_temp.junior_thread_keys("wake_reason")
WHERE "wake_reason"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_inbox_snooze_triggers"
SET "match" = pg_temp.junior_thread_keys("match")
WHERE "match"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_questions"
SET "request" = pg_temp.junior_thread_keys("request")
WHERE "request"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_questions"
SET "answer" = pg_temp.junior_thread_keys("answer")
WHERE "answer"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_thread_annotations"
SET "annotation_json" = pg_temp.junior_thread_keys("annotation_json")
WHERE "annotation_json"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_users"
SET "notification_schedule" = pg_temp.junior_thread_keys("notification_schedule")
WHERE "notification_schedule"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_users"
SET "preferences" = pg_temp.junior_thread_keys("preferences")
WHERE "preferences"::text ~ '[cC]onversationIds?": ';
