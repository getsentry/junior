-- Search reads an Inbox item's body through this index. A subject names
-- the item, and a question's title is on its question, so the item's title
-- leaves the search. The snapshot no longer has `title`,
-- `junior_inbox_items_search_idx`, or `junior_inbox_items_title_trgm_idx`.
-- They stay in the database for one release, because old workers still
-- write and read `title` while this migration runs, and the legacy triggers
-- name it. The next release drops them with those triggers.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "junior_inbox_items_body_search_idx" ON "junior_inbox_items" USING gin (setweight(to_tsvector('simple', "body"), 'B'));
