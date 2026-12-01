-- Give every Conversation the root, Destination row, Location, and
-- visibility of the root that its parent chain reaches. A child copies these
-- from its parent when it is created, so a child created before its root got
-- its first Location kept the root's old Destination. A row whose chain is
-- broken or has a cycle reaches no root and keeps its values.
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
)
UPDATE "junior_conversations" "row"
SET
  "root_conversation_id" = "tree"."root_id",
  "destination_id" = "root"."destination_id",
  "location_json" = CASE
    WHEN "row"."destination_id" IS DISTINCT FROM "root"."destination_id"
      THEN "root"."location_json"
    ELSE "row"."location_json"
  END,
  "visibility" = "root"."visibility"
FROM "tree"
JOIN "junior_conversations" "root" ON "root"."conversation_id" = "tree"."root_id"
WHERE "row"."conversation_id" = "tree"."conversation_id"
  AND (
    "row"."root_conversation_id" IS DISTINCT FROM "tree"."root_id"
    OR "row"."destination_id" IS DISTINCT FROM "root"."destination_id"
    OR "row"."visibility" IS DISTINCT FROM "root"."visibility"
  );
