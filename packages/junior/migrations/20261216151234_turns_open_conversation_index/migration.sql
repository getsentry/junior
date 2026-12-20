-- Reads that ask whether a Thread has open work, such as the child agent list, find its open Turns without a scan of every Turn.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "junior_turns_open_conversation_idx" ON "junior_turns" ("conversation_id") WHERE "state" in ('queued', 'running', 'waiting');
