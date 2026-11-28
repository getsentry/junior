-- A new row starts `idle`. Rows from before the column keep null, so the
-- status reconciler fills them after it copies their Watches from Redis.
ALTER TABLE "junior_conversations" ALTER COLUMN "status" SET DEFAULT 'idle';--> statement-breakpoint
-- NOT VALID skips the scan under lock and still checks every new write.
-- The next migration validates the existing rows.
ALTER TABLE "junior_conversations" ADD CONSTRAINT "junior_conversations_status_check" CHECK ("status" is null or "status" in ('working', 'needs_input', 'failed', 'stopped', 'idle', 'done')) NOT VALID;
