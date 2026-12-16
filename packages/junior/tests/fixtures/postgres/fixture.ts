import { inject } from "vitest";
import {
  parsePostgresHarnessConfig,
  createEmptyPostgresDatabase,
  getPostgresWorkerDatabaseUrl,
  type PostgresHarnessConfig,
} from "@sentry/junior-testing/postgres";
import type { JuniorSqlExecutor } from "@/db/db";
import { createPooledJuniorSqlExecutor } from "./executor";

export interface JuniorPostgresFixture {
  sql: JuniorSqlExecutor;
  close(): Promise<void>;
}

export interface JuniorPostgresDatabaseFixture extends JuniorPostgresFixture {
  connectionString: string;
  databaseName: string;
}

export function hasJuniorPostgresTestDatabase(): boolean {
  return Boolean(process.env["DATABASE_URL"]);
}

function getHarnessConfig(): PostgresHarnessConfig {
  const config = inject("juniorPostgresHarness");
  if (!config) {
    throw new Error(
      "DATABASE_URL is required for Junior Postgres test fixtures",
    );
  }
  return parsePostgresHarnessConfig(config);
}

export async function createMigratedJuniorSqlFixture(): Promise<JuniorPostgresFixture> {
  const config = getHarnessConfig();
  const pooled = createPooledJuniorSqlExecutor({
    applicationName: config.applicationName,
    connectionString: await getPostgresWorkerDatabaseUrl(config),
  });
  return {
    sql: pooled.db,
    close: () => pooled.close(),
  };
}

export async function createEmptyJuniorSqlFixture(): Promise<JuniorPostgresDatabaseFixture> {
  const config = getHarnessConfig();
  const database = await createEmptyPostgresDatabase(config);
  const pooled = createPooledJuniorSqlExecutor({
    applicationName: config.applicationName,
    connectionString: database.connectionString,
  });
  return {
    connectionString: database.connectionString,
    databaseName: database.databaseName,
    sql: pooled.db,
    close: async () => {
      await pooled.close();
      await database.close();
    },
  };
}
