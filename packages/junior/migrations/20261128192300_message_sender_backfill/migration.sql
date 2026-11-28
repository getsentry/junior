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
  AND "payload"->'meta'->>'eventType' IS NULL;
