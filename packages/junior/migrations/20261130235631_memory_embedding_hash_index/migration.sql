-- Each embedding row holds its full vector, so the missing-vector check read
-- the whole table on every heartbeat. With this index it reads only the index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "junior_memory_embeddings_current_hash_idx" ON "junior_memory_embeddings" ("memory_id","provider","model","content_hash");
