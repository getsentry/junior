CREATE TABLE "junior_directory_group_members" (
	"group_email" text,
	"member_email" text,
	CONSTRAINT "junior_directory_group_members_pkey" PRIMARY KEY("group_email","member_email")
);
--> statement-breakpoint
CREATE TABLE "junior_directory_groups" (
	"group_email" text PRIMARY KEY,
	"synced_by" text NOT NULL,
	"synced_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "junior_directory_group_members" ADD CONSTRAINT "junior_directory_group_members_rFBxJmrwsuRI_fkey" FOREIGN KEY ("group_email") REFERENCES "junior_directory_groups"("group_email") ON DELETE CASCADE;