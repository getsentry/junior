-- A waiting Turn records where its step stopped: `before_request` or
-- `tool_call`. The release before this one writes no `wait_kind`, while this
-- release rolls out and after a rollback. So this trigger sets `tool_call` on
-- its waits, which keeps their join behavior, and clears the column when a
-- Turn stops waiting. A later release drops this trigger.
ALTER TABLE "junior_turns" ADD COLUMN "wait_kind" text;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "junior_turns_legacy_wait_kind"()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."state" <> 'waiting' THEN
    NEW."wait_kind" := NULL;
  ELSIF NEW."wait_kind" IS NULL THEN
    NEW."wait_kind" := 'tool_call';
  END IF;
  RETURN NEW;
END;
$function$;--> statement-breakpoint
CREATE TRIGGER "junior_turns_legacy_wait_kind" BEFORE INSERT OR UPDATE OF "state" ON "junior_turns" FOR EACH ROW EXECUTE FUNCTION "junior_turns_legacy_wait_kind"();--> statement-breakpoint
-- Each Turn that waits now keeps today's join behavior.
-- junior:bounded-backfill: only the Turns that wait now, and the ADD COLUMN above already blocks app writes to the table until this migration commits.
UPDATE "junior_turns" SET "wait_kind" = 'tool_call' WHERE "state" = 'waiting';--> statement-breakpoint
-- `20261203205613_turn_wait_kind_check_validate` validates it.
ALTER TABLE "junior_turns" ADD CONSTRAINT "junior_turns_wait_kind_check" CHECK (("state" = 'waiting') = ("wait_kind" is not null)) NOT VALID;
