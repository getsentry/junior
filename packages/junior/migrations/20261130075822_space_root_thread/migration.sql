-- The Space root index replaces the Space Lead index.
DROP INDEX "junior_conversations_space_lead_idx";--> statement-breakpoint
-- A Space's root no longer has to be a Lead. Existing Spaces stop running
-- the Lead and run as an ordinary `thread` root. Setting a root's kind back
-- to `lead` gives that Space its Lead again.
-- junior:bounded-backfill: it changes only Lead rows, one for each Space.
UPDATE "junior_conversations" SET "kind" = 'thread' WHERE "kind" = 'lead';
