-- The stored Conversation status and the times that it reads. The column
-- starts with no default, so existing rows keep null and the status
-- heartbeat backfills them once. New rows then start `idle`.
ALTER TABLE "junior_conversations" ADD COLUMN "status" text;--> statement-breakpoint
ALTER TABLE "junior_conversations" ALTER COLUMN "status" SET DEFAULT 'idle';--> statement-breakpoint
ALTER TABLE "junior_conversations" ADD COLUMN "watch_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "junior_conversations" ADD COLUMN "status_expires_at" timestamp with time zone;--> statement-breakpoint
-- NOT VALID skips the scan under lock and still checks every new write.
-- The next migration validates the existing rows.
ALTER TABLE "junior_conversations" ADD CONSTRAINT "junior_conversations_status_check" CHECK ("status" is null or "status" in ('working', 'needs_input', 'failed', 'stopped', 'idle', 'done')) NOT VALID;
