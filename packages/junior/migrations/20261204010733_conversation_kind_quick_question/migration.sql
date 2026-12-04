-- A Quick question now has the kind `quick_question`. A writer of the
-- previous deploy still creates one as a `thread` and then sets
-- `quick_question_at`, so this trigger stores the kind of any row with
-- `quick_question_at`. NOT VALID skips the scan under lock, and every new
-- write is checked. The next migration moves the stored Quick questions.
-- Each new check accepts every value that the dropped one accepted, so the
-- release that is live during the deploy keeps writing.
-- squawk-ignore ban-drop-constraint -- unused since 0.328.0
ALTER TABLE "junior_conversations" DROP CONSTRAINT "junior_conversations_kind_check";--> statement-breakpoint
-- squawk-ignore ban-drop-constraint -- unused since 0.328.0
ALTER TABLE "junior_conversations" DROP CONSTRAINT "junior_conversations_kind_parent_check";--> statement-breakpoint
ALTER TABLE "junior_conversations" ADD CONSTRAINT "junior_conversations_kind_check" CHECK ("kind" in ('root', 'thread', 'automation', 'lead', 'task', 'quick_question')) NOT VALID;--> statement-breakpoint
ALTER TABLE "junior_conversations" ADD CONSTRAINT "junior_conversations_kind_parent_check" CHECK ("kind" is null or "kind" in ('root', 'thread') or (("kind" in ('automation', 'lead', 'quick_question')) = ("parent_conversation_id" is null))) NOT VALID;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "junior_conversations_quick_question_kind"()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
	NEW."kind" := 'quick_question';
	RETURN NEW;
END
$function$;--> statement-breakpoint
CREATE TRIGGER "junior_conversations_quick_question_kind" BEFORE INSERT OR UPDATE ON "junior_conversations" FOR EACH ROW WHEN (NEW."quick_question_at" IS NOT NULL AND NEW."kind" IS DISTINCT FROM 'quick_question') EXECUTE FUNCTION "junior_conversations_quick_question_kind"();
