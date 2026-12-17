-- Retention reads this to skip the events of a purged Thread that got no events after the purge.
ALTER TABLE "junior_threads" ADD COLUMN "events_after_purge" boolean DEFAULT false NOT NULL;
