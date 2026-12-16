import pg from "pg";
import { getPostgresTestDatabaseUrl } from "./worker";

export interface PostgresTestFixture<TDatabase> {
  db(): TDatabase;
  execute(statement: string, params?: readonly unknown[]): Promise<void>;
  close(): Promise<void>;
}

export async function createPostgresTestFixture<TDatabase>(
  connect: (pool: pg.Pool) => TDatabase,
): Promise<PostgresTestFixture<TDatabase>> {
  const pool = new pg.Pool({
    connectionString: await getPostgresTestDatabaseUrl(),
  });
  const db = connect(pool);
  return {
    db: () => db,
    execute: async (statement, params = []) => {
      await pool.query(statement, [...params]);
    },
    close: () => pool.end(),
  };
}
