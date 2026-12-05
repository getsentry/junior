-- Input whose author has no Identity, such as a bot that may not start Turns,
-- is stored with no actor. Dropping NOT NULL only widens what the column
-- takes, and the live release writes no null.
-- squawk-ignore ban-drop-not-null -- unused since 0.331.0
ALTER TABLE "junior_turn_inbox" ALTER COLUMN "actor_identity_id" DROP NOT NULL;
