ALTER TABLE "junior_artifact_previews" ADD COLUMN "reopen_id" text;--> statement-breakpoint
ALTER TABLE "junior_artifact_previews" ADD COLUMN "reopen_status" text;--> statement-breakpoint
ALTER TABLE "junior_artifact_previews" ADD COLUMN "reopen_updated_at" timestamp with time zone;--> statement-breakpoint
-- NOT VALID skips the scan of junior_artifact_previews under a write lock.
-- The next migration validates it.
ALTER TABLE "junior_artifact_previews" ADD CONSTRAINT "junior_artifact_previews_reopen_status_check" CHECK ("reopen_status" in ('queued', 'running', 'failed') and ("reopen_id" is null) = ("reopen_status" is null) and ("reopen_updated_at" is null) = ("reopen_status" is null)) NOT VALID;
