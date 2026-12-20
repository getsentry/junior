-- `junior_artifacts` becomes `junior_files`, so "artifacts" can name
-- published artifact sites. Releases up to 0.334.0 still use the old name,
-- and the view below serves their reads, upserts, updates, and deletes. Drop
-- the view once no running release uses it.
-- squawk-ignore renaming-table -- the view below serves releases up to 0.334.0
ALTER TABLE "junior_artifacts" RENAME TO "junior_files";--> statement-breakpoint
-- Old releases name no constraint or index: upserts infer them by column.
-- squawk-ignore renaming-object -- no release up to 0.334.0 names it
ALTER TABLE "junior_files" RENAME CONSTRAINT "junior_artifacts_visibility_check" TO "junior_files_visibility_check";--> statement-breakpoint
-- squawk-ignore renaming-object -- no release up to 0.334.0 names it
ALTER TABLE "junior_files" RENAME CONSTRAINT "junior_artifacts_path_visibility_check" TO "junior_files_path_visibility_check";--> statement-breakpoint
-- squawk-ignore renaming-object -- no release up to 0.334.0 names it
ALTER INDEX "junior_artifacts_conversation_path_uidx" RENAME TO "junior_files_conversation_path_uidx";--> statement-breakpoint
-- squawk-ignore renaming-object -- no release up to 0.334.0 names it
ALTER INDEX "junior_artifacts_permanent_sha_uidx" RENAME TO "junior_files_permanent_sha_uidx";--> statement-breakpoint
-- squawk-ignore renaming-object -- no release up to 0.334.0 names it
ALTER INDEX "junior_artifacts_gc_idx" RENAME TO "junior_files_gc_idx";--> statement-breakpoint
-- squawk-ignore renaming-object -- no release up to 0.334.0 names it
ALTER INDEX "junior_artifacts_conversation_idx" RENAME TO "junior_files_conversation_idx";--> statement-breakpoint
-- A single-table view is auto-updatable, and ON CONFLICT on it reaches the
-- table's unique indexes.
CREATE VIEW "junior_artifacts" AS SELECT * FROM "junior_files";
