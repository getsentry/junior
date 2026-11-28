-- The stored Conversation status and the Watch fact that it reads. The
-- status starts with no default, so existing rows keep null and the
-- backfill fills them once. New rows then start `idle`.
ALTER TABLE "junior_conversations" ADD COLUMN "status" text;--> statement-breakpoint
ALTER TABLE "junior_conversations" ALTER COLUMN "status" SET DEFAULT 'idle';--> statement-breakpoint
ALTER TABLE "junior_conversations" ADD COLUMN "watching" boolean DEFAULT false NOT NULL;
