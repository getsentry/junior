ALTER TABLE "junior_turns" ADD COLUMN "end_handle_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "junior_turns" ADD COLUMN "end_handled_at" timestamp with time zone;--> statement-breakpoint
-- The old workers handled these ends without recording it, and the next
-- Turn of a Conversation waits for an end that is not recorded.
-- junior:bounded-backfill: core Turns are not live yet, so junior_turns is small, and each ended Turn changes once.
UPDATE "junior_turns" SET "end_handled_at" = "ended_at" WHERE "ended_at" IS NOT NULL;
