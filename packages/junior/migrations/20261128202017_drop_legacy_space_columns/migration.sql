-- Drop the junior_spaces columns that drop_space_members kept in the
-- database. 0.320.0 has no schema entry for them, so it does not read them,
-- and its Space insert does not list them.
-- squawk-ignore ban-drop-column -- unused since 0.320.0
ALTER TABLE "junior_spaces" DROP COLUMN IF EXISTS "name";--> statement-breakpoint
-- squawk-ignore ban-drop-column -- unused since 0.320.0
ALTER TABLE "junior_spaces" DROP COLUMN IF EXISTS "visibility";--> statement-breakpoint
-- squawk-ignore ban-drop-column -- unused since 0.320.0
ALTER TABLE "junior_spaces" DROP COLUMN IF EXISTS "archived_at";
