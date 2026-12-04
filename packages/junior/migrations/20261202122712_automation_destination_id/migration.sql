-- Each Automation stores the id of its Slack channel's Destination row, so
-- reads join the Destination by id. The release before this one writes only
-- `team_id` and `channel_id`, while this release rolls out and after a
-- rollback. So this trigger sets `destination_id` from those columns on
-- every write, and adds the Destination row when the channel has none, as
-- `upsertDestination` does with an unknown visibility. The backfill below
-- fires it too. A later release drops `channel_id` and this trigger.
ALTER TABLE "junior_automations" ADD COLUMN "destination_id" text;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "junior_automations_legacy_destination"()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  INSERT INTO "junior_destinations" ("id", "provider", "provider_tenant_id", "provider_destination_id", "kind", "visibility", "metadata_json", "created_at", "updated_at")
  VALUES (
    gen_random_uuid()::text,
    'slack',
    NEW."team_id",
    NEW."channel_id",
    CASE WHEN NEW."channel_id" LIKE 'D%' THEN 'dm' WHEN NEW."channel_id" LIKE 'G%' THEN 'group' ELSE 'channel' END,
    'unknown',
    '{"platform":"slack"}'::jsonb,
    now(),
    now()
  )
  ON CONFLICT ("provider", "provider_tenant_id", "provider_destination_id") DO NOTHING;
  SELECT d."id" INTO NEW."destination_id" FROM "junior_destinations" d
    WHERE d."provider" = 'slack' AND d."provider_tenant_id" = NEW."team_id" AND d."provider_destination_id" = NEW."channel_id";
  RETURN NEW;
END;
$function$;--> statement-breakpoint
CREATE TRIGGER "junior_automations_legacy_destination" BEFORE INSERT OR UPDATE OF "team_id", "channel_id" ON "junior_automations" FOR EACH ROW EXECUTE FUNCTION "junior_automations_legacy_destination"();--> statement-breakpoint
-- junior:bounded-backfill: one small row per Automation, and the ADD COLUMN above already blocks app writes to the table until this migration commits.
UPDATE "junior_automations" SET "channel_id" = "channel_id";--> statement-breakpoint
-- The ADD COLUMN above holds the table lock, so this scan of one row per
-- Automation blocks nothing more.
-- squawk-ignore adding-not-nullable-field
ALTER TABLE "junior_automations" ALTER COLUMN "destination_id" SET NOT NULL;--> statement-breakpoint
-- `20261202122748_automation_destination_fk` validates it.
ALTER TABLE "junior_automations" ADD CONSTRAINT "junior_automations_destination_id_junior_destinations_id_fkey" FOREIGN KEY ("destination_id") REFERENCES "junior_destinations"("id") NOT VALID;
