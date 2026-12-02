-- One outbox row per message and place. The event index still allows one
-- row per message until the release after this one drops it.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "junior_turn_outbox_destination_idx" ON "junior_turn_outbox" ("conversation_id","event_seq","destination_key");
