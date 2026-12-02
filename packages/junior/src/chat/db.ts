import type { StateAdapter } from "chat";
import type { ChatConfig } from "@/chat/config";
import { createSqlStore } from "@/chat/conversations/sql/store";
import type { ConversationStore } from "@/chat/conversations/store";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import type { ConversationEventStore } from "@/chat/conversations/history";
import { createSqlConversationMessageSearchStore } from "@/chat/conversations/sql/message-search";
import type { ConversationMessageSearchStore } from "@/chat/conversations/message-search";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { JuniorSqlExecutor } from "@/db/db";
import { createJuniorSqlExecutor } from "@/db/executor";

/**
 * Build the SQL executor of an app context. It opens its pool on first use.
 * After `close`, every use throws: a closed app must not open a new pool.
 */
export function createAppSql(config: ChatConfig["sql"]): JuniorSqlExecutor {
  let current: JuniorSqlExecutor | undefined;
  let closed = false;
  const open = (): JuniorSqlExecutor => {
    if (closed) throw new Error("sql pool is closed");
    return (current ??= createJuniorSqlExecutor({
      connectionString: config.databaseUrl,
      driver: config.driver,
      statementTimeoutMs: config.statementTimeoutMs,
    }));
  };
  return {
    close: async () => {
      closed = true;
      const previous = current;
      current = undefined;
      await previous?.close();
    },
    db: () => open().db(),
    execute: (statement, params) => open().execute(statement, params),
    migrate: (migration) => open().migrate(migration),
    query: <T>(statement: string, params?: readonly unknown[]) =>
      open().query<T>(statement, params),
    queryIsolated: <T>(statement: string, params?: readonly unknown[]) =>
      open().queryIsolated<T>(statement, params),
    transaction: (callback) => open().transaction(callback),
    withLock: (lockName, callback) => open().withLock(lockName, callback),
    withMigrationLock: (migrationTable, callback) =>
      open().withMigrationLock(migrationTable, callback),
  };
}

/** The SQL-backed stores of an app context, built once on its executor. */
export interface AppStores {
  conversations: ConversationStore;
  events: ConversationEventStore;
  search: ConversationMessageSearchStore;
}

/** Build the SQL-backed stores of an app context. */
export function createAppStores(
  sql: JuniorSqlExecutor,
  state: StateAdapter,
  plugins: readonly PluginRegistration[],
): AppStores {
  return {
    conversations: createSqlStore(sql, state),
    events: createSqlConversationEventStore(sql, state),
    search: createSqlConversationMessageSearchStore(sql, plugins),
  };
}
