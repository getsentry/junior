CREATE TABLE "junior_tickets" (
	"id" uuid PRIMARY KEY,
	"closed_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"opened_at" timestamp with time zone NOT NULL,
	"provider" text NOT NULL,
	"provider_id" text NOT NULL,
	"state" text NOT NULL,
	"title" text,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "junior_code_changes" ADD COLUMN "draft" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "junior_code_changes" ADD COLUMN "opened_by_junior" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "junior_tickets_provider_id_idx" ON "junior_tickets" ("provider","provider_id");