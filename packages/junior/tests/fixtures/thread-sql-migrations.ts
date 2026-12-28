import type { MigrationMeta } from "drizzle-orm/migrator";

type SqlFixture = {
  sql: {
    execute: (query: string, params?: unknown[]) => Promise<unknown>;
  };
};

export const RETIRED_INBOX_ITEM_COLUMNS: readonly string[] = [
  "automation_id",
  "dedupe_key",
  "subject_title",
  "subject_title_parts",
  "subject_url",
  "provider",
  "provider_tenant_id",
  "visibility",
];

export async function applyCoreMigrations(
  fixture: SqlFixture,
  coreMigrations: readonly MigrationMeta[],
  fromIndex: number,
  toIndexExclusive: number = coreMigrations.length,
): Promise<void> {
  for (const migration of coreMigrations.slice(fromIndex, toIndexExclusive)) {
    for (const statement of migration.sql) {
      await fixture.sql.execute(statement);
    }
  }
}
