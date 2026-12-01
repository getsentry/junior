-- The Done tab pages closed items by when they closed.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "junior_inbox_items_closed_idx" ON "junior_inbox_items" ("closed_at" DESC,"id" DESC) WHERE "status" <> 'open';
