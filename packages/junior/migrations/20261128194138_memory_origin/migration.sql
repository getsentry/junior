ALTER TABLE "junior_memory_memories" ADD COLUMN "origin" text;--> statement-breakpoint
-- Before this column, the viewer read how Junior learned a memory from the
-- start of its write key: passive extraction wrote `session:` keys, and the
-- memory tool wrote `tool:` keys. Set the column once from those keys, so
-- no code reads them again.
-- junior:bounded-backfill: runs once over the memories of one install, and each row changes once. App writes add new rows and rarely change old ones.
UPDATE "junior_memory_memories"
SET "origin" = CASE
  WHEN "idempotency_key" LIKE 'session:%' THEN 'automatic'
  WHEN "idempotency_key" LIKE 'tool:%' THEN 'explicit'
END
WHERE "idempotency_key" LIKE 'session:%' OR "idempotency_key" LIKE 'tool:%';
