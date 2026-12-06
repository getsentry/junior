-- `junior_turn_inbox_unplaced_idx` replaces this index. The release that is
-- live during the deploy also filters on `held_at is null`, which the new
-- index still serves. `held_at` itself stays until a later release drops it.
-- Keep this alone: CONCURRENTLY runs outside a transaction.
DROP INDEX CONCURRENTLY IF EXISTS "junior_turn_inbox_waiting_created_idx";
