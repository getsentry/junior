ALTER TABLE "junior_conversation_events" ADD COLUMN "step_seq" integer;--> statement-breakpoint
-- Delivery found a Turn's replies by the `step:<turnId>:<stepSeq>:` start of
-- their write keys. It now reads `step_seq`. Only open Turns, and Turns that
-- ended in the last week, still look for replies.
-- junior:bounded-backfill: only step rows of open Turns and of Turns that ended in the last 7 days; the update sets one column.
UPDATE "junior_conversation_events"
SET "step_seq" = split_part("idempotency_key", ':', 3)::integer
WHERE "turn_id" IN (
    SELECT "id" FROM "junior_turns"
    WHERE "ended_at" IS NULL OR "ended_at" > now() - interval '7 days'
  )
  AND "idempotency_key" ~ '^step:[^:]+:[0-9]+:[0-9]+$'
  AND "step_seq" IS NULL;
