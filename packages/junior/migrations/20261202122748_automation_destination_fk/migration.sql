-- `20261202122712_automation_destination_id` added this FK as NOT VALID.
-- VALIDATE CONSTRAINT takes only SHARE UPDATE EXCLUSIVE, so reads and writes
-- keep going during the scan. Keep it alone in this migration: each
-- migration runs in one transaction, and a stronger lock in the same file
-- would be held for the whole scan.
ALTER TABLE "junior_automations" VALIDATE CONSTRAINT "junior_automations_destination_id_junior_destinations_id_fkey";
