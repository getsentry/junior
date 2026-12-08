-- The event search watermark. Rows from before it read -2, so the index does
-- not take in their older history all at once. Their next searchable event
-- starts their watermark. New rows start at -1, so the index has all their
-- events. Each statement changes only the catalog.
ALTER TABLE "junior_conversations" ADD COLUMN "last_searchable_seq" integer;--> statement-breakpoint
ALTER TABLE "junior_conversations" ADD COLUMN "search_indexed_seq" integer DEFAULT -2 NOT NULL;--> statement-breakpoint
ALTER TABLE "junior_conversations" ALTER COLUMN "search_indexed_seq" SET DEFAULT -1;
