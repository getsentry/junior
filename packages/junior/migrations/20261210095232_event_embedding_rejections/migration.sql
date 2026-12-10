-- No release reads the embedding of a row: search reads only rows of the
-- query's size, and a rejected event's row has size 0.
-- squawk-ignore ban-drop-not-null -- unused since 0.336.0
ALTER TABLE "junior_conversation_event_embeddings" ALTER COLUMN "embedding" DROP NOT NULL;
