-- Only a Space's root stores its Space, of any kind, so this index keeps one
-- root for each Space. It replaces the Space Lead index.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "junior_conversations_space_root_idx" ON "junior_conversations" ("space_id") WHERE "space_id" is not null;
