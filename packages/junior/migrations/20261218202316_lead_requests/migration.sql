CREATE TABLE "junior_lead_requests" (
	"lead_id" text,
	"message_seq" integer,
	"opened_by_turn" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"closed_by_turn" text,
	CONSTRAINT "junior_lead_requests_pkey" PRIMARY KEY("lead_id","message_seq")
);
--> statement-breakpoint
CREATE TABLE "junior_lead_work" (
	"lead_id" text,
	"message_seq" integer,
	"child_id" text,
	CONSTRAINT "junior_lead_work_pkey" PRIMARY KEY("lead_id","message_seq","child_id")
);
--> statement-breakpoint
CREATE INDEX "junior_lead_requests_status_idx" ON "junior_lead_requests" ("lead_id","status","message_seq");--> statement-breakpoint
CREATE INDEX "junior_lead_requests_open_idx" ON "junior_lead_requests" ("lead_id") WHERE "status" = 'open';--> statement-breakpoint
CREATE INDEX "junior_lead_work_child_idx" ON "junior_lead_work" ("child_id");--> statement-breakpoint
ALTER TABLE "junior_lead_requests" ADD CONSTRAINT "junior_lead_requests_message_fk" FOREIGN KEY ("lead_id","message_seq") REFERENCES "junior_thread_events"("thread_id","seq") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "junior_lead_work" ADD CONSTRAINT "junior_lead_work_child_id_junior_threads_thread_id_fkey" FOREIGN KEY ("child_id") REFERENCES "junior_threads"("thread_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "junior_lead_work" ADD CONSTRAINT "junior_lead_work_request_fk" FOREIGN KEY ("lead_id","message_seq") REFERENCES "junior_lead_requests"("lead_id","message_seq") ON DELETE CASCADE;