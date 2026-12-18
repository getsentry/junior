-- No release since 0.356.0 reads `execution_status` or
-- `execution_updated_at`, and only this index uses them. The columns stay:
-- the live release still names them in every insert into junior_threads.
-- The next release drops them. Keep this alone: CONCURRENTLY runs outside a
-- transaction.
DROP INDEX CONCURRENTLY IF EXISTS "junior_threads_active_idx";
