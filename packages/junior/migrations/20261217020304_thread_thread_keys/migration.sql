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
UPDATE "junior_threads"
SET "source_json" = pg_temp.junior_thread_keys("source_json")
WHERE "source_json"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_threads"
SET "location_json" = pg_temp.junior_thread_keys("location_json")
WHERE "location_json"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_threads"
SET "destination_json" = pg_temp.junior_thread_keys("destination_json")
WHERE "destination_json"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_threads"
SET "actor_json" = pg_temp.junior_thread_keys("actor_json")
WHERE "actor_json"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_threads"
SET "agent_config_json" = pg_temp.junior_thread_keys("agent_config_json")
WHERE "agent_config_json"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_turn_inbox"
SET "source" = pg_temp.junior_thread_keys("source")
WHERE "source"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_turn_inbox"
SET "destination" = pg_temp.junior_thread_keys("destination")
WHERE "destination"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_turn_inbox"
SET "payload" = pg_temp.junior_thread_keys("payload")
WHERE "payload"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_turn_inbox"
SET "trace_context" = pg_temp.junior_thread_keys("trace_context")
WHERE "trace_context"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_turn_outbox"
SET "destination" = pg_temp.junior_thread_keys("destination")
WHERE "destination"::text ~ '[cC]onversationIds?": ';
--> statement-breakpoint
-- junior:bounded-backfill: rewrites only rows written before 0.352.0, which no longer gets Conversation keys
UPDATE "junior_turn_operation_results"
SET "result" = pg_temp.junior_thread_keys("result")
WHERE "result"::text ~ '[cC]onversationIds?": ';
