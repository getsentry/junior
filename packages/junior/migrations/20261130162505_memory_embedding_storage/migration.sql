-- Keep each vector in its row. pgvector stores a vector out of line in TOAST
-- (STORAGE EXTERNAL) when the row passes about 2 KB, so a 1024-dimensional
-- row keeps only a pointer. The planner does not cost TOAST reads, so an exact
-- scan looks cheap and wins over the HNSW index, and each vector that a search
-- reads costs extra TOAST page reads. This changes the catalog only: new and
-- rewritten rows keep their vector in the row. The next migration rewrites
-- the existing rows, after this table lock is released.
ALTER TABLE "junior_memory_embeddings" ALTER COLUMN "embedding" SET STORAGE MAIN;
