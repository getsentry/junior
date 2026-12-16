-- The Thread outline reads person messages without the large payloads of the events beside them.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "junior_thread_events_outline_idx" ON "junior_thread_events" ("thread_id","seq") WHERE "type" = 'message' and "payload"->>'role' = 'user' and "payload"->'meta'->>'eventType' is null and coalesce("payload"->'meta'->>'explicitMention', 'true') <> 'false';
