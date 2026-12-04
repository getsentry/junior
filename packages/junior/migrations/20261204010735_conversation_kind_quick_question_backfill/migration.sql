-- Quick questions now have the kind `quick_question`. This runs in its own
-- transaction, after the one that changes the checks, so it holds no table
-- lock that blocks reads.
-- junior:bounded-backfill: runs once and sets only the kind of each Quick question once. Quick questions are few and short-lived.
UPDATE "junior_conversations"
SET "kind" = 'quick_question'
WHERE "quick_question_at" IS NOT NULL
  AND "kind" IS DISTINCT FROM 'quick_question';
