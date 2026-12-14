-- The artifact_preview_reopen migration added this check as NOT VALID.
-- VALIDATE CONSTRAINT takes only SHARE UPDATE EXCLUSIVE, so reads and writes
-- go on during the scan. It stays alone in this migration, which runs in one
-- transaction.
ALTER TABLE "junior_artifact_previews" VALIDATE CONSTRAINT "junior_artifact_previews_reopen_status_check";
