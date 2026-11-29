-- Junior no longer reads meaning from a Conversation id. Readers take the
-- surface from the stored Source, so this writes it once for rows that only
-- their id described.
-- junior:bounded-backfill: runs once, on old rows written before every root stored its Source. No writer changes them.
UPDATE "junior_conversations"
SET "source" = CASE
    WHEN "conversation_id" LIKE 'slack:%' THEN 'slack'
    WHEN "conversation_id" LIKE 'scheduler:%' THEN 'scheduler'
    WHEN "conversation_id" LIKE 'api:%' THEN 'api'
    ELSE 'web'
  END,
  "detail_version" = "detail_version" + 1
WHERE "source" IS NULL
  AND (
    "conversation_id" LIKE 'slack:%'
    OR "conversation_id" LIKE 'scheduler:%'
    OR "conversation_id" LIKE 'api:%'
    OR "conversation_id" LIKE 'local:web:%'
  );--> statement-breakpoint

-- An ACP session is an API Conversation, not a dashboard one. It takes no
-- dashboard Message and cannot move to Slack.
-- junior:bounded-backfill: runs once, on the few ACP sessions. Writers keep a stored Source.
UPDATE "junior_conversations"
SET "source" = 'api', "detail_version" = "detail_version" + 1
WHERE "source" = 'web' AND "conversation_id" LIKE 'local:acp:%';--> statement-breakpoint

-- An event automation run's id is its dispatch id. Readers take the dispatch
-- from dispatch_id, as they do for a Scheduled automation run.
-- junior:bounded-backfill: runs once. Settled runs have no writer, and few runs are running.
UPDATE "junior_automation_runs" AS "run"
SET "dispatch_id" = "run"."id"
FROM "junior_automations" AS "automation"
WHERE "automation"."id" = "run"."automation_id"
  AND "automation"."kind" = 'event'
  AND "run"."dispatch_id" IS NULL;--> statement-breakpoint

-- Readers tell a parent message by `meta.fromParentAgent`, not its author id.
-- junior:bounded-backfill: only parent messages, which exist since 2026-11-22; the update sets one payload field.
UPDATE "junior_conversation_events"
SET "payload" = jsonb_set("payload", '{meta,fromParentAgent}', 'true')
WHERE "type" IN ('message', 'message_updated')
  AND "payload"->'meta'->'author'->>'userId' LIKE 'parent-agent:%'
  AND "payload"->'meta'->'fromParentAgent' IS NULL;--> statement-breakpoint

-- Readers tell an Event message by `meta.eventType`, not its author id. Event
-- messages saved before July 2026 have no type, so they get a placeholder.
-- junior:bounded-backfill: only Event messages from June and July 2026, which no writer changes; the update sets one payload field.
UPDATE "junior_conversation_events"
SET "payload" = jsonb_set("payload", '{meta,eventType}', '"legacy"')
WHERE "type" IN ('message', 'message_updated')
  AND (
    "payload"->'meta'->'author'->>'userId' = 'UJRNEVENT'
    OR "payload"->'meta'->'author'->>'userId' LIKE 'UJRNEVENT:%'
  )
  AND "payload"->'meta'->>'eventType' IS NULL;--> statement-breakpoint

-- Readers find a Turn's replies by `meta.turnId`, not the message id. Only
-- open and just-ended Turns ask, so the last week of replies is enough.
-- junior:bounded-backfill: only assistant messages from the last 7 days; the update sets one payload field.
UPDATE "junior_conversation_events"
SET "payload" = jsonb_set(
  "payload",
  '{meta}',
  coalesce("payload"->'meta', '{}'::jsonb)
    || jsonb_build_object(
      'turnId',
      substring("payload"->>'messageId' from '^(.+):assistant:')
    )
)
WHERE "type" IN ('message', 'message_updated')
  AND "created_at" > now() - interval '7 days'
  AND "payload"->>'role' = 'assistant'
  AND "payload"->'meta'->'turnId' IS NULL
  AND "payload"->>'messageId' ~ '^.+:assistant:';
