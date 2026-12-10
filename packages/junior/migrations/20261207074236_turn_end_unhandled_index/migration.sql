-- Each claim and the sweep find ended Turns whose Turn-ended work is not done.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "junior_turns_end_unhandled_idx" ON "junior_turns" ("conversation_id","end_published_at") WHERE "ended_at" is not null and "end_handled_at" is null;
