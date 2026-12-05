-- A dashboard message joins only its author's running Turn, so core keeps
-- it as `steer`. Every row has `interrupt` or `defer`. NOT VALID skips the
-- scan under lock and still checks every new write. A release before this
-- one places a `steer` input as `defer`.
-- squawk-ignore ban-drop-constraint -- unused since 0.330.0; the new check allows every value it allowed
ALTER TABLE "junior_turn_inbox" DROP CONSTRAINT "junior_turn_inbox_delivery_check";--> statement-breakpoint
ALTER TABLE "junior_turn_inbox" ADD CONSTRAINT "junior_turn_inbox_delivery_check" CHECK ("delivery" in ('interrupt', 'steer', 'defer')) NOT VALID;
