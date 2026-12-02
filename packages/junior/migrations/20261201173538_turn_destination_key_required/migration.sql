-- Every outbox row, and every inbox row with a Destination, must have its
-- exact Destination key. Both tables are empty in production, because core
-- Turns run only behind JUNIOR_TURN_ENGINE, so the scans under lock read no
-- rows. The release that is live during the deploy writes the key in every
-- insert.
-- squawk-ignore adding-not-nullable-field
ALTER TABLE "junior_turn_outbox" ALTER COLUMN "destination_key" SET NOT NULL;--> statement-breakpoint
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE "junior_turn_inbox" ADD CONSTRAINT "junior_turn_inbox_destination_key_check" CHECK ("destination" is null or "destination_key" is not null);
