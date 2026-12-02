-- `junior_turn_inbox_unplaced_idx` replaces this index. The release that is
-- live during the deploy also filters on `held_at is null`, which the new
-- index still serves. The snapshot no longer has `held_at`, but the column
-- stays in the database for one release, because that release reads it. A
-- later migration drops it. Keep this alone: CONCURRENTLY runs outside a
-- transaction.
DROP INDEX CONCURRENTLY IF EXISTS "junior_turn_inbox_waiting_created_idx";
