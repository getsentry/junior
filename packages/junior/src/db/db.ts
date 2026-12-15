import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { MigrationConfig } from "drizzle-orm/migrator";

export type JuniorDatabase = PgAsyncDatabase<PgQueryResultHKT>;

export interface JuniorSqlDatabase {
  db(): JuniorDatabase;
  transaction<T>(callback: () => Promise<T>): Promise<T>;
  withLock<T>(lockName: string, callback: () => Promise<T>): Promise<T>;
}

export interface JuniorSqlMigrationExecutor extends JuniorSqlDatabase {
  execute(statement: string, params?: readonly unknown[]): Promise<void>;
  migrate(config: MigrationConfig): Promise<void>;
  query<T = unknown>(
    statement: string,
    params?: readonly unknown[],
  ): Promise<T[]>;
  withMigrationLock<T>(
    migrationTable: string,
    callback: () => Promise<T>,
  ): Promise<T>;
}

export interface JuniorSqlExecutor extends JuniorSqlMigrationExecutor {
  close(): Promise<void>;
  queryIsolated<T = unknown>(
    statement: string,
    params?: readonly unknown[],
  ): Promise<T[]>;
}
