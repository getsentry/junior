-- Store the newest event seq and the first event time of each Thread that has
-- events and no activity in the last day. A row that this statement skips
-- reads both from its events until its next event stores them.
-- junior:bounded-backfill: only rows with no activity for a day; few app writes change them, and those wait only for this statement.
UPDATE "junior_threads" AS "thread"
SET
  "last_event_seq" = (
    SELECT max("event"."seq")
    FROM "junior_thread_events" AS "event"
    WHERE "event"."thread_id" = "thread"."thread_id"
  ),
  "first_event_at" = (
    SELECT "event"."created_at"
    FROM "junior_thread_events" AS "event"
    WHERE "event"."thread_id" = "thread"."thread_id"
    ORDER BY "event"."seq"
    LIMIT 1
  )
WHERE "thread"."last_activity_at" < now() - interval '1 day'
  AND "thread"."last_event_seq" IS NULL
  AND EXISTS (
    SELECT 1
    FROM "junior_thread_events" AS "event"
    WHERE "event"."thread_id" = "thread"."thread_id"
  );
