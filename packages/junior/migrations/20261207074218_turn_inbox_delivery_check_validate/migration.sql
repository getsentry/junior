-- 20261207074217_turn_inbox_input added this check as NOT VALID. VALIDATE
-- CONSTRAINT takes only SHARE UPDATE EXCLUSIVE, so reads and writes keep going
-- during the scan. Keep it alone in this migration: each migration runs in one
-- transaction, and a stronger lock in the same file would be held for the
-- whole scan.
ALTER TABLE "junior_turn_inbox" VALIDATE CONSTRAINT "junior_turn_inbox_delivery_check";
