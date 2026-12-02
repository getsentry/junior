-- A Turn can wait. No row is waiting yet, so NOT VALID only skips the scan
-- under lock, and every new write is checked. The new state check accepts
-- every value that the dropped one accepted, so the release that is live
-- during the deploy keeps writing.
ALTER TABLE "junior_turns" ADD COLUMN "wait_reasons" jsonb;--> statement-breakpoint
ALTER TABLE "junior_turns" ADD COLUMN "wait_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "junior_turns" ADD COLUMN "cleared_wait_reasons" jsonb;--> statement-breakpoint
ALTER TABLE "junior_turns" ADD CONSTRAINT "junior_turns_wait_check" CHECK (("state" = 'waiting') = ("wait_reasons" is not null) and ("state" = 'waiting') = ("wait_until" is not null)) NOT VALID;--> statement-breakpoint
-- squawk-ignore ban-drop-constraint -- unused since 0.324.0
ALTER TABLE "junior_turns" DROP CONSTRAINT "junior_turns_state_check";--> statement-breakpoint
ALTER TABLE "junior_turns" ADD CONSTRAINT "junior_turns_state_check" CHECK ("state" in ('queued', 'running', 'waiting', 'completed', 'failed', 'cancelled')) NOT VALID;
