-- The heartbeat finds `working` rows with no work through this index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "junior_conversations_working_idx" ON "junior_conversations" ("conversation_id") WHERE "status" = 'working';
