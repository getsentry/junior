-- Postgres ignores the statistics of partial expression indexes, so without
-- these it takes each tool call id to match 0.5% of a Conversation's tool
-- starts, and it filters every start through type_idx instead of reading
-- tool_start_idx. readConversationEventRows filters by this exact expression.
-- ANALYZE fills the statistics now instead of at the next autovacuum; it reads
-- a sample and does not block reads or writes.
CREATE STATISTICS IF NOT EXISTS "junior_conversation_events_tool_call_id_stats"
  ON ("payload"->>'toolCallId')
  FROM "junior_conversation_events";
--> statement-breakpoint
ANALYZE "junior_conversation_events";
