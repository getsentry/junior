-- A Space's root no longer has to be a Lead, and a new Space gets a `thread`
-- root. Each existing Lead becomes a `thread` root, so its Space's agent runs
-- the ordinary root behavior. The release that this migration follows finds a
-- Space's root by its `space_id`, not by `kind = 'lead'`. To give one Space
-- its Lead back, set its root's `kind` to `lead` again.
-- junior:bounded-backfill: runs once, on the one root of each Space. Spaces are new and few.
UPDATE "junior_conversations"
SET "kind" = 'thread', "detail_version" = "detail_version" + 1
WHERE "kind" = 'lead';
