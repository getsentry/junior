-- Reads find the items of one owner, such as the open items of a
-- Conversation, through the stored owner.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "junior_inbox_items_owner_idx" ON "junior_inbox_items" ("owner_id","owner_kind","status");
