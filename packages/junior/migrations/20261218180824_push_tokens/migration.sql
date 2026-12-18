CREATE TABLE "junior_push_tokens" (
	"id" text PRIMARY KEY,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"address" text NOT NULL,
	"p256dh" text,
	"auth" text,
	"environment" text,
	"bundle_id" text,
	"thread_id" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "junior_push_tokens_kind_fields" CHECK (case "kind"
        when 'web' then "p256dh" is not null and "auth" is not null and "environment" is null and "bundle_id" is null and "thread_id" is null
        when 'apns' then "environment" is not null and "bundle_id" is not null and "p256dh" is null and "auth" is null and "thread_id" is null
        when 'apns_widget' then "environment" is not null and "bundle_id" is not null and "p256dh" is null and "auth" is null and "thread_id" is null
        when 'apns_live_activity_start' then "environment" is not null and "bundle_id" is not null and "p256dh" is null and "auth" is null and "thread_id" is null
        when 'apns_live_activity' then "environment" is not null and "bundle_id" is not null and "p256dh" is null and "auth" is null and "thread_id" is not null
        else false
      end)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "junior_push_tokens_kind_address_uidx" ON "junior_push_tokens" ("kind","address");--> statement-breakpoint
CREATE INDEX "junior_push_tokens_user_idx" ON "junior_push_tokens" ("user_id");--> statement-breakpoint
CREATE INDEX "junior_push_tokens_thread_idx" ON "junior_push_tokens" ("thread_id") WHERE "thread_id" is not null;--> statement-breakpoint
ALTER TABLE "junior_push_tokens" ADD CONSTRAINT "junior_push_tokens_user_id_junior_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "junior_users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "junior_push_tokens" ADD CONSTRAINT "junior_push_tokens_thread_id_junior_threads_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "junior_threads"("thread_id") ON DELETE CASCADE;--> statement-breakpoint
INSERT INTO "junior_push_tokens" ("id", "user_id", "kind", "address", "p256dh", "auth", "created_at", "updated_at")
SELECT "id", "user_id", 'web', "endpoint", "p256dh", "auth", "created_at", "updated_at" FROM "junior_push_subscriptions";--> statement-breakpoint
-- junior:bounded-backfill: one row per pushed Inbox item and person, and only pushes write the channel.
UPDATE "junior_inbox_item_deliveries" SET "channel" = 'push' WHERE "channel" = 'web_push';
