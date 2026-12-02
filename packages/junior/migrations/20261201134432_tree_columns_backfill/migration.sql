-- Give every Conversation the root, Destination row, Location, and
-- visibility of the root that its parent chain reaches. A child copies these
-- from its parent when it is created, so a child created before its root got
-- its first Location kept the root's old Destination. A row whose chain is
-- broken or has a cycle reaches no root and keeps its values.
-- The statement never makes a private row public: that changes who can read
-- it, so a person decides it. It skips a row that a live write changed after
-- the statement started, so the old release's writes win.
-- junior:bounded-backfill: updates only the rows whose values differ from their root's, which few rows are; the other rows are read and not locked.
WITH RECURSIVE "tree" ("conversation_id", "root_id", "path") AS (
  SELECT "conversation_id", "conversation_id", ARRAY["conversation_id"]
  FROM "junior_conversations"
  WHERE "parent_conversation_id" IS NULL
  UNION ALL
  SELECT "child"."conversation_id", "tree"."root_id", "tree"."path" || "child"."conversation_id"
  FROM "junior_conversations" "child"
  JOIN "tree" ON "child"."parent_conversation_id" = "tree"."conversation_id"
  WHERE "child"."conversation_id" <> ALL ("tree"."path")
),
"next" AS (
  SELECT
    "tree"."conversation_id",
    "old"."parent_conversation_id" AS "old_parent_id",
    "old"."root_conversation_id" AS "old_root_id",
    "old"."destination_id" AS "old_destination_id",
    "old"."location_json" AS "old_location",
    "old"."visibility" AS "old_visibility",
    "tree"."root_id",
    "root"."destination_id",
    CASE
      WHEN "old"."destination_id" IS DISTINCT FROM "root"."destination_id"
        THEN "root"."location_json"
      ELSE "old"."location_json"
    END AS "location",
    CASE
      WHEN "old"."visibility" = 'private' THEN 'private'
      ELSE "root"."visibility"
    END AS "visibility"
  FROM "tree"
  JOIN "junior_conversations" "old" ON "old"."conversation_id" = "tree"."conversation_id"
  JOIN "junior_conversations" "root" ON "root"."conversation_id" = "tree"."root_id"
)
UPDATE "junior_conversations" "row"
SET
  "root_conversation_id" = "next"."root_id",
  "destination_id" = "next"."destination_id",
  "location_json" = "next"."location",
  "visibility" = "next"."visibility"
FROM "next"
WHERE "row"."conversation_id" = "next"."conversation_id"
  AND (
    "next"."root_id" IS DISTINCT FROM "next"."old_root_id"
    OR "next"."destination_id" IS DISTINCT FROM "next"."old_destination_id"
    OR "next"."visibility" IS DISTINCT FROM "next"."old_visibility"
  )
  -- Postgres checks these again on a row that a live write changed.
  AND "row"."parent_conversation_id" IS NOT DISTINCT FROM "next"."old_parent_id"
  AND "row"."root_conversation_id" IS NOT DISTINCT FROM "next"."old_root_id"
  AND "row"."destination_id" IS NOT DISTINCT FROM "next"."old_destination_id"
  AND "row"."location_json" IS NOT DISTINCT FROM "next"."old_location"
  AND "row"."visibility" IS NOT DISTINCT FROM "next"."old_visibility";
