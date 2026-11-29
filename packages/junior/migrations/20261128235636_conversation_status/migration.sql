-- The stored Conversation status. It starts with no default, so existing
-- rows keep null and the backfill fills them once. New rows then start
-- `idle`.
ALTER TABLE "junior_conversations" ADD COLUMN "status" text;--> statement-breakpoint
ALTER TABLE "junior_conversations" ALTER COLUMN "status" SET DEFAULT 'idle';
