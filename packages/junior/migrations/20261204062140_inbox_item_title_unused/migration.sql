-- Since 0.317.0 a question item's content is on its question, and no worker
-- writes it on the item. This trigger copied an older worker's item content
-- onto the question. New code writes no `title`, so an update keeps the old
-- copy, and the trigger would put that stale title back on the question.
DROP TRIGGER IF EXISTS "junior_inbox_items_legacy_subject_question" ON "junior_inbox_items";--> statement-breakpoint
-- squawk-ignore ban-drop-function -- unused since 0.317.0
DROP FUNCTION IF EXISTS "junior_inbox_items_legacy_question"();--> statement-breakpoint
-- New code writes no title on an Inbox item, so the column takes null.
-- `junior_inbox_items_legacy_write` still copies a question's title onto
-- its item for the live release, which reads a missing title as empty. The
-- next release drops the column with that copy.
-- squawk-ignore ban-drop-not-null -- unused since 0.328.0
ALTER TABLE "junior_inbox_items" ALTER COLUMN "title" DROP NOT NULL;
