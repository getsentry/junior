CREATE TABLE "junior_artifact_previews" (
	"slug" text PRIMARY KEY,
	"conversation_id" text NOT NULL,
	"sandbox_id" text NOT NULL,
	"upstream_url" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "junior_artifact_previews_upstream_url_check" CHECK ("upstream_url" ~ '^https://')
);
--> statement-breakpoint
CREATE INDEX "junior_artifact_previews_conversation_id_idx" ON "junior_artifact_previews" ("conversation_id");--> statement-breakpoint
ALTER TABLE "junior_artifact_previews" ADD CONSTRAINT "junior_artifact_previews_slug_fk" FOREIGN KEY ("slug") REFERENCES "junior_artifacts"("slug") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "junior_artifact_previews" ADD CONSTRAINT "junior_artifact_previews_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "junior_conversations"("conversation_id") ON DELETE CASCADE;