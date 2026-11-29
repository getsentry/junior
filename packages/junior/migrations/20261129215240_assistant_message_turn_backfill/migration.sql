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
