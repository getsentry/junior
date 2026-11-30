-- Move existing vectors out of TOAST into their rows. Setting a column to
-- itself keeps the TOAST pointer, so this writes a new, equal vector. Reads do
-- not wait, and neither do inserts of new embeddings.
-- junior:bounded-backfill: each embedding is written once and then only deleted (archive, supersede) or replaced by an operator re-embed, so few writes wait for it.
UPDATE "junior_memory_embeddings" SET "embedding" = subvector("embedding", 1, "dimensions");--> statement-breakpoint
-- The table now has about one row per page. Update its stats, so the planner
-- does not misjudge its row count until autovacuum runs.
ANALYZE "junior_memory_embeddings";
