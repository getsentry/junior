-- The main Turn engine is removed. When a main Turn waited on a sign-in, nothing
-- can end that wait now, so its Thread shows `needs_input` after the sign-in
-- link expires. Set these Threads to `idle`, the same as an expired core sign-in.
-- A main sign-in request has no `turnId`. A core sign-in request has one.
-- A cancelled Turn did not write a status, so the last-event check skips it.
-- junior:bounded-backfill: it changes only `needs_input` Threads whose last Turn or sign-in event is a main sign-in request, and nothing makes new main sign-in requests.
UPDATE "junior_threads" AS "thread"
SET "status" = 'idle', "detail_version" = "thread"."detail_version" + 1
WHERE "thread"."status" = 'needs_input'
  AND "thread"."stopped_at" IS NULL
  AND "thread"."automated_turn_limit_at" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "junior_turns" AS "turn"
    WHERE "turn"."conversation_id" = "thread"."thread_id"
      AND "turn"."state" IN ('queued', 'running', 'waiting')
  )
  AND COALESCE((
    SELECT "latest"."type" = 'authorization_requested'
      AND NOT ("latest"."payload" ? 'turnId')
    FROM "junior_thread_events" AS "latest"
    WHERE "latest"."thread_id" = "thread"."thread_id"
      AND "latest"."type" IN (
        'turn_started',
        'turn_completed',
        'turn_failed',
        'authorization_requested',
        'authorization_completed'
      )
      AND NOT (
        "latest"."type" = 'turn_completed'
        AND COALESCE("latest"."payload"->>'outcome', '') = 'cancelled'
      )
    ORDER BY "latest"."seq" DESC
    LIMIT 1
  ), false);
