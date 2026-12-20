-- 0.357.0 has no schema entry for `execution_status` or
-- `execution_updated_at`, so it does not read them, and its Thread insert
-- does not list them.
-- squawk-ignore ban-drop-column -- unused since 0.357.0
ALTER TABLE "junior_threads" DROP COLUMN IF EXISTS "execution_status";--> statement-breakpoint
-- squawk-ignore ban-drop-column -- unused since 0.357.0
ALTER TABLE "junior_threads" DROP COLUMN IF EXISTS "execution_updated_at";
