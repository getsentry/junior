ALTER TABLE "junior_turn_inbox" ADD COLUMN "requester_identity_id" text;--> statement-breakpoint
-- The column is new, so every row is null and passes the constraint. NOT
-- VALID skips the scan under lock and still checks every new write.
ALTER TABLE "junior_turn_inbox" ADD CONSTRAINT "junior_turn_inbox_TbVf3945fv6v_fkey" FOREIGN KEY ("requester_identity_id") REFERENCES "junior_identities"("id") NOT VALID;
