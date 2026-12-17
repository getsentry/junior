-- Each Thread stores the seq of its newest event and the time of its first
-- event, so readers do not compute them from the events on each request.
-- Each statement changes only the catalog.
ALTER TABLE "junior_threads" ADD COLUMN "last_event_seq" integer;--> statement-breakpoint
ALTER TABLE "junior_threads" ADD COLUMN "first_event_at" timestamp with time zone;
