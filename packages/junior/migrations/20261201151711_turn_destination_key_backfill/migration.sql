-- Rows from before 20261201071200_turn_destination_key have no key. Give them
-- the key that `exactDestinationKey` gives their Destination. The release
-- that is live during the deploy keys every row that it writes.
-- junior:bounded-backfill: core Turns are not live, so few rows have no key.
UPDATE "junior_turn_inbox" SET "destination_key" = CASE "destination"->>'platform' WHEN 'slack' THEN 'slack:' || ("destination"->>'teamId') || ':' || ("destination"->>'channelId') || ':' || coalesce("destination"->>'threadTs', '') WHEN 'local' THEN 'local:' || ("destination"->>'conversationId') ELSE "destination"::text END WHERE "destination" IS NOT NULL AND "destination_key" IS NULL;--> statement-breakpoint
-- junior:bounded-backfill: core Turns are not live, so few rows have no key.
UPDATE "junior_turn_outbox" SET "destination_key" = CASE "destination"->>'platform' WHEN 'slack' THEN 'slack:' || ("destination"->>'teamId') || ':' || ("destination"->>'channelId') || ':' || coalesce("destination"->>'threadTs', '') WHEN 'local' THEN 'local:' || ("destination"->>'conversationId') ELSE "destination"::text END WHERE "destination_key" IS NULL;--> statement-breakpoint
-- NOT VALID skips the scan under lock, and every new write is checked. A
-- later release validates them.
ALTER TABLE "junior_turn_inbox" ADD CONSTRAINT "junior_turn_inbox_destination_key_check" CHECK ("destination" is null or "destination_key" is not null) NOT VALID;--> statement-breakpoint
ALTER TABLE "junior_turn_outbox" ADD CONSTRAINT "junior_turn_outbox_destination_key_check" CHECK ("destination_key" is not null) NOT VALID;
