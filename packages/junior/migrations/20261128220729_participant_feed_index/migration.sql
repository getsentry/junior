CREATE INDEX CONCURRENTLY IF NOT EXISTS "junior_conversation_participants_user_feed_idx" ON "junior_conversation_participants" ("user_id","root_last_activity_at" DESC,"root_conversation_id");
