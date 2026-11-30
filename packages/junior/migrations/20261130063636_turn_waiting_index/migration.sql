CREATE INDEX CONCURRENTLY IF NOT EXISTS "junior_turns_waiting_conversation_idx" ON "junior_turns" ("conversation_id") WHERE "state" = 'waiting';--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "junior_turns_waiting_until_idx" ON "junior_turns" ("wait_until") WHERE "state" = 'waiting';
