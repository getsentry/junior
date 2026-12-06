-- The event search heartbeat reads the Conversations with searchable events
-- above their watermark through this index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "junior_conversations_search_unindexed_idx" ON "junior_conversations" ("conversation_id") WHERE "last_searchable_seq" > "search_indexed_seq";
