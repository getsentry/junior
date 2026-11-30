-- Inputs can wait with no Turn, and the worker places them. Every row
-- written before this change already has its Turn and is never placed, so
-- the default only fills the column.
ALTER TABLE "junior_turn_inbox" ADD COLUMN "delivery" text DEFAULT 'defer' NOT NULL;--> statement-breakpoint
-- The app sets `delivery` on every write. 0.322.0 writes inputs only from
-- the core Turn engine, which no production Source uses yet.
-- squawk-ignore ban-drop-default
ALTER TABLE "junior_turn_inbox" ALTER COLUMN "delivery" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "junior_turn_inbox" ADD COLUMN "dropped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "junior_turn_inbox" ADD COLUMN "held_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "junior_turns" ADD COLUMN "not_before" timestamp with time zone;--> statement-breakpoint
-- 0.322.0 reads `turn_id` only in joins and equality filters, which skip a
-- null, and no release writes a null yet.
-- squawk-ignore ban-drop-not-null -- unused since 0.322.0
ALTER TABLE "junior_turn_inbox" ALTER COLUMN "turn_id" DROP NOT NULL;--> statement-breakpoint
-- Every row has `defer`. NOT VALID skips the scan under lock and still
-- checks every new write.
ALTER TABLE "junior_turn_inbox" ADD CONSTRAINT "junior_turn_inbox_delivery_check" CHECK ("delivery" in ('interrupt', 'defer')) NOT VALID;
