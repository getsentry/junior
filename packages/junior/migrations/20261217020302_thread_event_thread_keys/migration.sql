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
-- junior:bounded-backfill: Thread events are append-only, so the rows that have Conversation keys are old and idle
UPDATE "junior_thread_events"
SET "payload" = pg_temp.junior_thread_keys("payload")
WHERE "payload"::text ~ '[cC]onversationIds?": ';
