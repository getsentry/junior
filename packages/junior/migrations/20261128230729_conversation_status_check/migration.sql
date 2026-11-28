-- NOT VALID skips the scan under lock and still checks every new write.
-- The next migration validates the existing rows.
ALTER TABLE "junior_conversations" ADD CONSTRAINT "junior_conversations_status_check" CHECK ("status" is null or "status" in ('working', 'needs_input', 'failed', 'stopped', 'idle', 'done')) NOT VALID;
