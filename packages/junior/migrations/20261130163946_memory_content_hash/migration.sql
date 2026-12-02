ALTER TABLE "junior_memory_memories" ADD COLUMN "content_hash" text;--> statement-breakpoint
-- New code writes the hash with each memory. The release before this one
-- still writes memories without it while this release rolls out, so a
-- trigger fills it with the same hash as `hashEmbeddedContent()`: sha256 hex
-- of the UTF-8 content. Memory content never changes after insert. A later
-- release drops the trigger and makes the column NOT NULL.
CREATE OR REPLACE FUNCTION "junior_memory_memories_legacy_content_hash"()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  NEW."content_hash" := encode(sha256(convert_to(NEW."content", 'UTF8')), 'hex');
  RETURN NEW;
END;
$function$;--> statement-breakpoint
CREATE TRIGGER "junior_memory_memories_legacy_content_hash" BEFORE INSERT OR UPDATE ON "junior_memory_memories" FOR EACH ROW WHEN (NEW."content_hash" IS NULL) EXECUTE FUNCTION "junior_memory_memories_legacy_content_hash"();--> statement-breakpoint
-- junior:bounded-backfill: it writes each memory row once. Memories are short facts that Junior saves a few at a time, so the table is small next to the Conversation tables.
UPDATE "junior_memory_memories"
SET "content_hash" = encode(sha256(convert_to("content", 'UTF8')), 'hex')
WHERE "content_hash" IS NULL;
