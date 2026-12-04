-- A waiting Turn records where its step stopped: `before_request` or
-- `tool_call`. Each Turn that waits now keeps today's join behavior.
ALTER TABLE "junior_turns" ADD COLUMN "wait_kind" text;--> statement-breakpoint
-- junior:bounded-backfill: only the Turns that wait now, and the ADD COLUMN above already blocks app writes to the table until this migration commits.
UPDATE "junior_turns" SET "wait_kind" = 'tool_call' WHERE "state" = 'waiting';--> statement-breakpoint
-- `20261203205613_turn_wait_kind_check_validate` validates it.
ALTER TABLE "junior_turns" ADD CONSTRAINT "junior_turns_wait_kind_check" CHECK (("state" = 'waiting') = ("wait_kind" is not null)) NOT VALID;
