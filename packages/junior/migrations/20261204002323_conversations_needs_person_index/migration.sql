-- The feed's Needs you rows read the roots whose roll-up asks for a person
-- from stored statuses through this index, not from the Inbox.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "junior_conversations_needs_person_idx" ON "junior_conversations" ("root_conversation_id") WHERE "status" in ('needs_input', 'failed');
