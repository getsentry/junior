CREATE TABLE "junior_conversation_event_embedding_skips" (
	"conversation_id" text,
	"seq" integer,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "junior_conversation_event_embedding_skips_pk" PRIMARY KEY("conversation_id","seq")
);
--> statement-breakpoint
ALTER TABLE "junior_conversation_event_embedding_skips" ADD CONSTRAINT "junior_conversation_event_embedding_skips_event_fk" FOREIGN KEY ("conversation_id","seq") REFERENCES "junior_conversation_events"("conversation_id","seq") ON DELETE CASCADE;