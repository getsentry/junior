CREATE TABLE "junior_thread_event_embedding_skips" (
	"thread_id" text,
	"seq" integer,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "junior_thread_event_embedding_skips_pk" PRIMARY KEY("thread_id","seq")
);
--> statement-breakpoint
ALTER TABLE "junior_thread_event_embedding_skips" ADD CONSTRAINT "junior_thread_event_embedding_skips_event_fk" FOREIGN KEY ("thread_id","seq") REFERENCES "junior_thread_events"("thread_id","seq") ON DELETE CASCADE;