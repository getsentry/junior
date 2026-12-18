-- The main Turn engine is removed. Delete the `turn.engine` settings that chose it.
-- junior:bounded-backfill: only the few Spaces and channels that set `turn.engine` have a row, and nothing writes the key now.
DELETE FROM "junior_space_configurations" WHERE "key" = 'turn.engine';--> statement-breakpoint
-- junior:bounded-backfill: only the few Spaces and channels that set `turn.engine` have a row, and nothing writes the key now.
DELETE FROM "junior_location_configurations" WHERE "key" = 'turn.engine';
