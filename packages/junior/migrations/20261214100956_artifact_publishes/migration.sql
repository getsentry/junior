CREATE TABLE "junior_artifact_publishes" (
	"slug" text PRIMARY KEY,
	"id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"requested_by_user_id" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "junior_artifact_publishes_status_check" CHECK ("status" in ('queued', 'running', 'published', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "junior_artifacts" ADD COLUMN "draft_commit_sha" text;--> statement-breakpoint
ALTER TABLE "junior_artifacts" ADD COLUMN "draft_saved_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "junior_artifact_publishes_conversation_id_idx" ON "junior_artifact_publishes" ("conversation_id");--> statement-breakpoint
CREATE INDEX "junior_artifact_publishes_requested_by_user_id_idx" ON "junior_artifact_publishes" ("requested_by_user_id");--> statement-breakpoint
ALTER TABLE "junior_artifact_publishes" ADD CONSTRAINT "junior_artifact_publishes_slug_fk" FOREIGN KEY ("slug") REFERENCES "junior_artifacts"("slug") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "junior_artifact_publishes" ADD CONSTRAINT "junior_artifact_publishes_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "junior_conversations"("conversation_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "junior_artifact_publishes" ADD CONSTRAINT "junior_artifact_publishes_requested_by_user_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "junior_users"("id") ON DELETE CASCADE;--> statement-breakpoint
-- NOT VALID skips the scan of junior_artifacts under a write lock. The next
-- migration validates it.
ALTER TABLE "junior_artifacts" ADD CONSTRAINT "junior_artifacts_draft_check" CHECK (("draft_commit_sha" is null) = ("draft_saved_at" is null)) NOT VALID;