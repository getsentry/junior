-- No release since 0.335.0 reads or writes junior_artifacts: it now names
-- the artifacts table, so the view over junior_files goes first.
-- squawk-ignore ban-drop-view -- unused since 0.335.0
DROP VIEW "junior_artifacts";--> statement-breakpoint
CREATE TABLE "junior_artifact_versions" (
	"slug" text,
	"commit_sha" text,
	"manifest" jsonb NOT NULL,
	"published" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "junior_artifact_versions_pk" PRIMARY KEY("slug","commit_sha"),
	CONSTRAINT "junior_artifact_versions_commit_sha_check" CHECK ("commit_sha" ~ '^[0-9a-f]{40}$')
);
--> statement-breakpoint
CREATE TABLE "junior_artifacts" (
	"slug" text PRIMARY KEY,
	"owner_user_id" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "junior_artifacts_slug_check" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length("slug") <= 58)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "junior_artifact_versions_published_uidx" ON "junior_artifact_versions" ("slug") WHERE "published";--> statement-breakpoint
ALTER TABLE "junior_artifact_versions" ADD CONSTRAINT "junior_artifact_versions_slug_fk" FOREIGN KEY ("slug") REFERENCES "junior_artifacts"("slug") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "junior_artifacts" ADD CONSTRAINT "junior_artifacts_owner_user_fk" FOREIGN KEY ("owner_user_id") REFERENCES "junior_users"("id");