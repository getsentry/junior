-- 20261214100956_artifact_publishes added this check as NOT VALID. VALIDATE
-- CONSTRAINT takes only SHARE UPDATE EXCLUSIVE, so reads and writes go on
-- during the scan. It stays alone in this migration, which runs in one
-- transaction.
ALTER TABLE "junior_artifacts" VALIDATE CONSTRAINT "junior_artifacts_draft_check";
