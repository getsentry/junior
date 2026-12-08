-- The sweep finds waiting inputs that no wake placed through this index.
-- It replaces `junior_turn_inbox_waiting_created_idx`, whose predicate also
-- names `held_at`, which no code writes now.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "junior_turn_inbox_unplaced_idx" ON "junior_turn_inbox" ("created_at") WHERE "turn_id" is null and "dropped_at" is null;
