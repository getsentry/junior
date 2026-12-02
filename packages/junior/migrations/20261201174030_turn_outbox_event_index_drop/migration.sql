-- Every outbox insert now names `junior_turn_outbox_destination_idx`, so a
-- reply event can have one row per Destination. The release that is live
-- during the deploy inserts with no conflict target, so it still works with
-- this index gone. Keep it alone: CONCURRENTLY runs outside a transaction.
DROP INDEX CONCURRENTLY IF EXISTS "junior_turn_outbox_event_idx";
