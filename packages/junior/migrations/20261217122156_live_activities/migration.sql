CREATE TABLE "junior_live_activities" (
	"id" text PRIMARY KEY,
	"user_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"token" text NOT NULL,
	"bundle_id" text NOT NULL,
	"environment" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "junior_live_activities_token_uidx" ON "junior_live_activities" ("token");--> statement-breakpoint
CREATE INDEX "junior_live_activities_thread_idx" ON "junior_live_activities" ("thread_id");--> statement-breakpoint
CREATE INDEX "junior_live_activities_user_idx" ON "junior_live_activities" ("user_id");--> statement-breakpoint
ALTER TABLE "junior_live_activities" ADD CONSTRAINT "junior_live_activities_user_id_junior_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "junior_users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "junior_live_activities" ADD CONSTRAINT "junior_live_activities_thread_id_junior_threads_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "junior_threads"("thread_id") ON DELETE CASCADE;