-- Sign-in waits now end 24 hours after they start. A Turn that waited before that
-- change has no deadline, so its Thread can stay `needs_input` with no limit.
-- Give each of these waits 24 hours from now. The wait sweep then ends it.
-- junior:bounded-backfill: it changes only waiting Turns with no deadline. Only sign-in waits had none, and new ones get a deadline.
UPDATE "junior_turns"
SET "wait_until" = now() + interval '24 hours'
WHERE "state" = 'waiting'
  AND "wait_until" = 'infinity';
