-- An outbox row can be skipped. No row is skipped yet, so NOT VALID only
-- skips the scan under lock, and every new write is checked. The new check
-- accepts every value that the dropped one accepted, so the release that is
-- live during the deploy keeps writing.
-- squawk-ignore ban-drop-constraint -- unused since 0.326.0
ALTER TABLE "junior_turn_outbox" DROP CONSTRAINT "junior_turn_outbox_state_check";--> statement-breakpoint
ALTER TABLE "junior_turn_outbox" ADD CONSTRAINT "junior_turn_outbox_state_check" CHECK ("state" in ('pending', 'sent', 'failed', 'skipped')) NOT VALID;
