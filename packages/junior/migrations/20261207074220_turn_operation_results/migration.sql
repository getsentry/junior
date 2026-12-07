-- A core Turn's side-effect tool results, by operation key, so a repeat in a
-- later step returns the first result. A new table, so no lock waits on rows.
CREATE TABLE "junior_turn_operation_results" (
	"turn_id" uuid,
	"operation_key" text,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "junior_turn_operation_results_pkey" PRIMARY KEY("turn_id","operation_key")
);
--> statement-breakpoint
ALTER TABLE "junior_turn_operation_results" ADD CONSTRAINT "junior_turn_operation_results_turn_id_junior_turns_id_fkey" FOREIGN KEY ("turn_id") REFERENCES "junior_turns"("id") ON DELETE CASCADE;
