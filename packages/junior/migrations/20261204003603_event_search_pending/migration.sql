CREATE TABLE "junior_event_search_pending" (
	"conversation_id" text PRIMARY KEY,
	"claimed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "junior_event_search_pending" ADD CONSTRAINT "junior_event_search_pending_conversation_fk" FOREIGN KEY ("conversation_id") REFERENCES "junior_conversations"("conversation_id") ON DELETE CASCADE;