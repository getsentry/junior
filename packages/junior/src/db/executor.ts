import { Client } from "@neondatabase/serverless";
import type { JuniorSqlExecutor } from "./db";
import { createNeonJuniorSqlExecutor } from "./neon";
import { createPostgresJuniorSqlExecutor } from "./postgres";
import type { SqlDriver } from "@/chat/config";
import { DEFAULT_SQL_STATEMENT_TIMEOUT_MS } from "@/config/sql";

export function createJuniorSqlExecutor(args: {
  connectionString: string;
  driver: SqlDriver;
  onInfo?: (message: string) => void;
  statementTimeoutMs?: number | false;
}): JuniorSqlExecutor {
  const statementTimeoutMs =
    args.statementTimeoutMs ?? DEFAULT_SQL_STATEMENT_TIMEOUT_MS;
  if (args.driver === "postgres") {
    return createPostgresJuniorSqlExecutor({
      connectionString: args.connectionString,
      onInfo: args.onInfo,
      statementTimeoutMs,
    });
  }
  return createNeonJuniorSqlExecutor({
    connectionString: args.connectionString,
    Client,
    onInfo: args.onInfo,
    statementTimeoutMs,
  });
}
