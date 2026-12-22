CREATE TABLE "junior_live_activity_follows" (
	"user_id" text NOT NULL,
	"thread_id" text,
	"automation_id" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "junior_live_activity_follows_target" CHECK (num_nonnulls("thread_id", "automation_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "junior_users" ADD COLUMN "live_activity_pinned_threads" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "junior_users" ADD COLUMN "live_activity_stale_minutes" integer DEFAULT 60 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "junior_live_activity_follows_user_thread_uidx" ON "junior_live_activity_follows" ("user_id","thread_id") WHERE "thread_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "junior_live_activity_follows_user_automation_uidx" ON "junior_live_activity_follows" ("user_id","automation_id") WHERE "automation_id" is not null;--> statement-breakpoint
CREATE INDEX "junior_live_activity_follows_thread_idx" ON "junior_live_activity_follows" ("thread_id") WHERE "thread_id" is not null;--> statement-breakpoint
CREATE INDEX "junior_live_activity_follows_automation_idx" ON "junior_live_activity_follows" ("automation_id") WHERE "automation_id" is not null;--> statement-breakpoint
ALTER TABLE "junior_live_activity_follows" ADD CONSTRAINT "junior_live_activity_follows_user_id_junior_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "junior_users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "junior_live_activity_follows" ADD CONSTRAINT "junior_live_activity_follows_bkMHmhMqB3jZ_fkey" FOREIGN KEY ("thread_id") REFERENCES "junior_threads"("thread_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "junior_live_activity_follows" ADD CONSTRAINT "junior_live_activity_follows_F7A585PqUao2_fkey" FOREIGN KEY ("automation_id") REFERENCES "junior_automations"("id") ON DELETE CASCADE;