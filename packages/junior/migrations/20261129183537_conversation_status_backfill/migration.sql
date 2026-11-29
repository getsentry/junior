-- Rows from before the stored status start `idle`. Readers now read the
-- column, so map each open row's derived status once: a stop, a queued or
-- running Turn, an open action Inbox item or a live sign-in request, or a
-- failed latest Turn. A finished row stays `idle`: it shows the same as
-- `done`, and its next event sets it.
-- junior:bounded-backfill: it changes only open rows that are stopped, active, waiting on a person, or failed.
UPDATE "junior_conversations" AS "conversation"
SET "status" = "derived"."status"
FROM (
  SELECT "row"."conversation_id", CASE
    WHEN "row"."stopped_at" IS NOT NULL THEN 'stopped'
    WHEN "row"."execution_status" IN ('pending', 'running', 'paused', 'awaiting_resume') THEN 'working'
    WHEN EXISTS (
      SELECT 1 FROM "junior_inbox_items" AS "item"
      WHERE "item"."status" = 'open'
        AND "item"."kind" = 'action'
        AND (
          ("item"."subject_kind" = 'reply' AND "item"."subject_id" = "row"."conversation_id")
          OR ("item"."subject_kind" = 'question' AND "item"."subject_id" = ANY(ARRAY(
            SELECT "question"."id" FROM "junior_questions" AS "question"
            WHERE "question"."conversation_id" = "row"."conversation_id"
          )))
        )
    ) OR COALESCE((
      SELECT "request"."created_at" > now() - interval '24 hours'
        AND NOT EXISTS (
          SELECT 1 FROM "junior_conversation_events" AS "wait_end"
          WHERE "wait_end"."conversation_id" = "request"."conversation_id"
            AND "wait_end"."type" IN ('authorization_completed', 'turn_started', 'turn_completed', 'turn_failed')
            AND "wait_end"."seq" > "request"."seq"
        )
      FROM "junior_conversation_events" AS "request"
      WHERE "request"."conversation_id" = "row"."conversation_id"
        AND "request"."type" = 'authorization_requested'
      ORDER BY "request"."seq" DESC
      LIMIT 1
    ), false) THEN 'needs_input'
    WHEN "row"."execution_status" = 'failed' OR COALESCE((
      SELECT NOT EXISTS (
        SELECT 1 FROM "junior_conversation_events" AS "later"
        WHERE "later"."conversation_id" = "failure"."conversation_id"
          AND "later"."type" IN ('turn_started', 'turn_completed')
          AND "later"."seq" > "failure"."seq"
      )
      FROM "junior_conversation_events" AS "failure"
      WHERE "failure"."conversation_id" = "row"."conversation_id"
        AND "failure"."type" = 'turn_failed'
      ORDER BY "failure"."seq" DESC
      LIMIT 1
    ), false) THEN 'failed'
    ELSE 'idle'
  END AS "status"
  FROM "junior_conversations" AS "row"
  WHERE "row"."status" = 'idle' AND "row"."archived_at" IS NULL
) AS "derived"
WHERE "conversation"."conversation_id" = "derived"."conversation_id"
  AND "conversation"."status" = 'idle'
  AND "derived"."status" <> 'idle';
