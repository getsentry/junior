-- VALIDATE CONSTRAINT takes only SHARE UPDATE EXCLUSIVE, so reads and writes
-- keep going during the scan. Keep it alone in this migration: each
-- migration runs in one transaction.
ALTER TABLE "junior_conversations" VALIDATE CONSTRAINT "junior_conversations_status_check";
