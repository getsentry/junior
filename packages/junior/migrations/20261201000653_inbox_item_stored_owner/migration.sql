-- `owner_kind` and `owner_id` stay: an item stores its owner again, and
-- `insertInboxItem` writes it. Both columns are already in every database
-- with NOT NULL, because `20261126154025_inbox_item_owners` kept them, so
-- this migration adds no column. The legacy trigger used to set them from
-- `junior.inbox_item_owner_kind` and `junior.inbox_item_owner_id` on every
-- new-code insert. It now keeps the owner that the insert wrote, and reads
-- the settings only for the release before this one, which sets them and
-- writes no owner.
CREATE OR REPLACE FUNCTION "junior_inbox_items_legacy_write"()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE
  question record;
BEGIN
  IF TG_OP = 'INSERT' AND NEW."dedupe_key" IS NULL THEN
    NEW."owner_kind" := coalesce(NEW."owner_kind", nullif(current_setting('junior.inbox_item_owner_kind', true), ''));
    NEW."owner_id" := coalesce(NEW."owner_id", nullif(current_setting('junior.inbox_item_owner_id', true), ''));
    IF NEW."owner_kind" IS NULL OR NEW."owner_id" IS NULL THEN
      RAISE EXCEPTION 'Inbox item % has no owner to write', NEW."id";
    END IF;
    NEW."dedupe_key" := CASE
        WHEN NEW."subject_kind" IN ('automation', 'reply', 'todo') THEN NEW."subject_kind" || ':' || NEW."subject_id"
        WHEN NEW."subject_kind" = 'question' THEN NEW."subject_id"
        ELSE 'plugin:' || NEW."subject_kind" || ':' || NEW."subject_id"
      END;
    NEW."visibility" := CASE
        WHEN NEW."subject_kind" = 'todo' THEN 'private'
        WHEN NEW."owner_kind" = 'automation' THEN (SELECT d."visibility" FROM "junior_automations" a JOIN "junior_destinations" d ON d."provider" = 'slack' AND d."provider_tenant_id" = a."team_id" AND d."provider_destination_id" = a."channel_id" WHERE a."id" = NEW."owner_id")
        ELSE (SELECT CASE WHEN r."visibility" = 'public' THEN d."visibility" END FROM "junior_conversations" o JOIN "junior_conversations" r ON r."conversation_id" = o."root_conversation_id" JOIN "junior_destinations" d ON d."id" = r."destination_id" WHERE o."conversation_id" = NEW."owner_id")
      END;
    IF NEW."visibility" IS DISTINCT FROM 'public' THEN
      NEW."visibility" := 'private';
    END IF;
  END IF;
  IF NEW."subject_kind" = 'question'
    AND (NEW."title" IS NULL OR NEW."body" IS NULL OR (NEW."kind" = 'action' AND NEW."request" IS NULL))
  THEN
    SELECT q."title", q."body", q."request" INTO question FROM "junior_questions" q WHERE q."id" = NEW."subject_id";
    NEW."title" := coalesce(NEW."title", question."title", '');
    NEW."body" := coalesce(NEW."body", question."body", '');
    IF NEW."kind" = 'action' AND NEW."request" IS NULL THEN
      -- The release before this one reads `evidence`, not `related`.
      NEW."request" := CASE
          WHEN question."request" ? 'related' THEN (question."request" - 'related') || jsonb_build_object('evidence', question."request" -> 'related')
          ELSE coalesce(question."request", '{}'::jsonb)
        END;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
