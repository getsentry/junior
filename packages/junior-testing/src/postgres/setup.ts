import pg from "pg";
import { afterAll, beforeEach } from "vitest";
import { getPostgresTestDatabaseUrl } from "./worker";
import { resetPostgresTestDatabase } from "./reset";

const resetPool = new pg.Pool({
  connectionString: await getPostgresTestDatabaseUrl(),
  max: 1,
});

beforeEach(async () => {
  await resetPostgresTestDatabase(resetPool);
});

afterAll(async () => {
  await resetPool.end();
});
