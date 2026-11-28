-- The stored Conversation status and the Watch expiry that it reads. Both
-- start null. The status reconciler in each heartbeat fills the status of
-- existing rows, one page per run, so this migration rewrites no rows.
ALTER TABLE "junior_conversations" ADD COLUMN "status" text;--> statement-breakpoint
ALTER TABLE "junior_conversations" ADD COLUMN "watch_expires_at" timestamp with time zone;
