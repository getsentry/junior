ALTER TABLE "junior_conversation_participants" ADD COLUMN "root_last_activity_at" timestamp with time zone;--> statement-breakpoint
-- Each participant row holds its root's `last_activity_at`, the feed's sort
-- key, so a person's feed reads their rows in feed order from
-- `junior_conversation_participants_user_feed_idx` and stops at the page.
-- Two triggers keep the copy equal to the root's, for every writer, also an
-- old release during the rollout: a new row reads it from its root, and a
-- change to a root's activity writes it to the root's rows. The insert
-- trigger does not lock the root: a Turn in a child holds the child's row,
-- and a leave locks the root before the children, so a lock here deadlocks.
-- Known gap: a row inserted while another transaction changes the root's
-- activity keeps the older value until the root's next activity.
CREATE OR REPLACE FUNCTION "junior_conversation_participants_root_activity"()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  SELECT "last_activity_at" INTO NEW."root_last_activity_at"
  FROM "junior_conversations"
  WHERE "conversation_id" = NEW."root_conversation_id";
  RETURN NEW;
END;
$function$;--> statement-breakpoint
CREATE TRIGGER "junior_conversation_participants_root_activity" BEFORE INSERT ON "junior_conversation_participants" FOR EACH ROW EXECUTE FUNCTION "junior_conversation_participants_root_activity"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "junior_conversations_participant_activity"()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  UPDATE "junior_conversation_participants"
  SET "root_last_activity_at" = NEW."last_activity_at"
  WHERE "root_conversation_id" = NEW."conversation_id";
  RETURN NULL;
END;
$function$;--> statement-breakpoint
-- Only a root has participant rows.
CREATE TRIGGER "junior_conversations_participant_activity" AFTER UPDATE OF "last_activity_at" ON "junior_conversations" FOR EACH ROW WHEN (NEW."last_activity_at" IS DISTINCT FROM OLD."last_activity_at" AND NEW."parent_conversation_id" IS NULL) EXECUTE FUNCTION "junior_conversations_participant_activity"();--> statement-breakpoint
-- junior:bounded-backfill: one small row per person on each root, written once. The column is new, so no app write changes it meanwhile.
UPDATE "junior_conversation_participants" AS "participant"
SET "root_last_activity_at" = "root"."last_activity_at"
FROM "junior_conversations" AS "root"
WHERE "root"."conversation_id" = "participant"."root_conversation_id";
