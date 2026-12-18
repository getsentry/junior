import type { MigrationMeta } from "drizzle-orm/migrator";
import type { buildJuniorSqlThread } from "./sql";

type SqlFixture = {
  sql: {
    execute: (query: string, params?: unknown[]) => Promise<unknown>;
  };
};

export const RETIRED_THREAD_COLUMNS: readonly string[] = [
  "execution_status",
  "execution_updated_at",
];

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

export async function insertLegacyThread(
  fixture: SqlFixture,
  thread: ReturnType<typeof buildJuniorSqlThread>,
): Promise<void> {
  await fixture.sql.execute(
    `INSERT INTO junior_conversations (
       conversation_id,
       source,
       destination_json,
       actor_json,
       channel_name,
       title,
       created_at,
       last_activity_at,
       updated_at,
       execution_status,
       root_conversation_id
     ) VALUES (
       $1, $2, $3::jsonb, $4::jsonb, $5, $6, $7, $8, $9, $10, $11
     )`,
    [
      thread.threadId,
      thread.source ?? null,
      JSON.stringify(thread.destination ?? null),
      JSON.stringify(thread.actor ?? null),
      thread.channelName ?? null,
      thread.title ?? null,
      thread.createdAt,
      thread.lastActivityAt,
      thread.updatedAt,
      "idle",
      thread.rootThreadId ?? thread.threadId,
    ],
  );
}

export async function insertLegacyThreadEvent(
  fixture: SqlFixture,
  event: {
    threadId: string;
    createdAt: Date;
    historyVersion: number;
    payload: Record<string, unknown>;
    seq: number;
    type: string;
  },
): Promise<void> {
  await fixture.sql.execute(
    `INSERT INTO junior_conversation_events (
       conversation_id,
       seq,
       history_version,
       schema_version,
       type,
       payload,
       created_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6::jsonb, $7
     )`,
    [
      event.threadId,
      event.seq,
      event.historyVersion,
      1,
      event.type,
      JSON.stringify(event.payload),
      event.createdAt,
    ],
  );
}
