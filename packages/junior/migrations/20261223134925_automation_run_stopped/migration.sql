-- An Automation run can be stopped. No run is stopped yet, so NOT VALID only
-- skips the scan under lock, and every new write is checked. The new check
-- accepts every value that the dropped one accepted, so the release that is
-- live during the deploy keeps writing.
-- squawk-ignore ban-drop-constraint -- unused since 0.363.0
ALTER TABLE "junior_automation_runs" DROP CONSTRAINT "junior_automation_runs_status_check";--> statement-breakpoint
ALTER TABLE "junior_automation_runs" ADD CONSTRAINT "junior_automation_runs_status_check" CHECK ("status" in ('pending', 'running', 'completed', 'failed', 'blocked', 'skipped', 'stopped')) NOT VALID;
