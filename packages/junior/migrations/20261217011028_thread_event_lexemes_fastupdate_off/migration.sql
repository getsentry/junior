-- Each lexeme insert adds its own entries to the GIN index, so no insert stops to merge the pending list of earlier inserts.
ALTER INDEX "junior_thread_event_lexemes_lexemes_idx" SET (fastupdate = off);
