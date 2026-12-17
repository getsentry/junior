-- Earlier releases did not set events_after_purge. Set it on each purged Thread that got events after its purge, so retention deletes them.
-- junior:bounded-backfill: changes only purged Threads that still have events, which few do, because retention deletes them each day.
UPDATE "junior_threads"
SET "events_after_purge" = true
WHERE "transcript_purged_at" IS NOT NULL
  AND NOT "events_after_purge"
  AND EXISTS (
    SELECT 1
    FROM "junior_thread_events"
    WHERE "junior_thread_events"."thread_id" = "junior_threads"."thread_id"
  );
