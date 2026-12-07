ALTER TABLE "junior_turns" ADD COLUMN "step_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "junior_turns" ADD COLUMN "active_ms" bigint DEFAULT 0 NOT NULL;