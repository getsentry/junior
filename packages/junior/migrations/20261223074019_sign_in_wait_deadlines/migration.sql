-- A sign-in wait had no deadline, so a Turn whose sign-in nobody finished waits
-- forever and its Thread stays `needs_input`. New sign-in waits end 24 hours after
-- they start. Give the sign-in waits that exist now the same deadline, from now,
-- so the wait sweep ends them as it ends new ones.
-- A wait with no reasons, or with a reason that is not a sign-in (`auth:`), stays without a deadline.
-- junior:bounded-backfill: it changes only waiting Turns with no deadline whose reasons are all sign-ins, and new sign-in waits get a deadline.
UPDATE "junior_turns"
SET "wait_until" = now() + interval '24 hours'
WHERE "state" = 'waiting'
  AND "wait_until" = 'infinity'
  AND jsonb_array_length("wait_reasons") > 0
  AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements_text("wait_reasons") AS "reason"
    WHERE "reason" NOT LIKE 'auth:%'
  );
